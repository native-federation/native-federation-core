import type {
  MappingPackageConfig,
  UnresolvedFederationConfig,
} from '../domain/config/federation-config.contract.js';
import { isExcluded, type MappingLookup } from './select-mappings.js';
import { keptShared } from './drop-external-declarations.js';
import { logger } from '../utils/logger.js';
import { subpathOf } from '../utils/normalize.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

// A library is a mapping or a shared package, never both, and the mapping takes it (see
// docs/architecture/shared-mappings.md). Applied to each set of mapping names, so the returned
// function warns once per name across calls.
export function dropMappedShared(
  lookup: MappingLookup<MappingPackageConfig>
): <T extends Declarations>(config: T) => T {
  const warned = new Set<string>();
  return config => {
    const mapped = new Set<string>();
    for (const name of Object.keys(config.sharedMappings)) {
      // A `*` key names a library only through a match listed or reached.
      if (name.includes('*')) continue;
      const match = lookup(name)!;
      if (!isExcluded(name, match.package)) mapped.add(name).add(match.packageName);
    }
    return {
      ...config,
      shared: keptShared(config.shared, (key, name, custom) => {
        const taken = mapped.has(name) ? name : mapped.has(key) ? key : undefined;
        if (taken === undefined) return true;
        if (!warned.has(taken)) {
          warned.add(taken);
          const leaveOut = custom
            ? 'its .custom() key'
            : taken === name
              ? `fromPackageJson(...).skip(['${name}'])`
              : `secondaries: { exclude: ['${subpathOf(taken)}'] } on '${name}'`;
          logger.warn(
            `'${taken}' is both a shared mapping and a shared package, so it is built from ` +
              `source as a mapping. Remove it from shared (${leaveOut}) to silence this.`
          );
        }
        return false;
      }),
    };
  };
}
