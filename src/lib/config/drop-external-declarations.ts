import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';
import { subpathOf } from '../utils/normalize.js';
import { keptShared } from './shared-entries.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

function keeper(externals: readonly string[]) {
  const warned = new Set<string>();
  return (name: string, field: string, leaveOut: () => string): boolean => {
    const external = externals.find(pattern => matchesName(name, pattern));
    if (external === undefined) return true;
    if (!warned.has(name)) {
      warned.add(name);
      logger.warn(
        `'${name}' is declared in ${field} but matches the external '${external}'; externals ` +
          `win, so it is not built or published. To silence this, ${leaveOut()}.`
      );
    }
    return false;
  };
}

export function dropExternalPackages<C>(
  externals: readonly string[],
  packages: Record<string, C>
): Record<string, C> {
  const isKept = keeper(externals);
  return Object.fromEntries(
    Object.entries(packages).filter(([name]) =>
      isKept(
        name,
        'shared',
        () => `leave '${name}' out of shared, e.g. with fromPackageJson(...).skip(['${name}'])`
      )
    )
  );
}

// Applied again after wildcard mappings expand, so the returned function warns once across calls.
export function dropExternalDeclarations(
  externals: readonly string[]
): <T extends Declarations>(config: T) => T {
  const isKept = keeper(externals);
  const leaveOutShared = (name: string, key: string, custom: boolean) => () =>
    custom
      ? 'remove it from .custom(), or from shared.custom in a hand-written map'
      : `exclude it with secondaries: { exclude: ['${subpathOf(key)}'] } on '${name}'`;
  return config => ({
    ...config,
    shared: keptShared(config.shared, (key, name, custom) =>
      isKept(key, 'shared', leaveOutShared(name, key, custom))
    ),
    sharedMappings: Object.fromEntries(
      Object.entries(config.sharedMappings).filter(([name]) =>
        isKept(
          name,
          'sharedMappings',
          () =>
            "leave it out of sharedMappings: skip its paths key or entry, or exclude it in its package's " +
            'secondaries'
        )
      )
    ),
  });
}
