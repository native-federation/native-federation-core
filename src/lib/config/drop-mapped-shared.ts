import type {
  MappingPackageConfig,
  UnresolvedFederationConfig,
} from '../domain/config/federation-config.contract.js';
import type { MappingLookup } from './select-mappings.js';
import { keptShared } from './drop-external-declarations.js';
import { logger } from '../utils/logger.js';
import { subpathOf } from '../utils/normalize.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

// A library is a mapping or a shared package, never both, and a published mapping takes it (see
// docs/architecture/shared-mappings.md). `sharedMappings` holds the published names only.
export function dropMappedShared<T extends Declarations>(
  config: T,
  lookup: MappingLookup<MappingPackageConfig>
): T {
  const mapped = new Set<string>();
  for (const name of Object.keys(config.sharedMappings)) {
    mapped.add(name).add(lookup(name)!.packageName);
  }
  const warned = new Set<string>();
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
}
