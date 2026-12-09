import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { NormalizedSharedDependenciesConfig } from '../domain/config/dependency-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';
import { subpathOf } from '../utils/normalize.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

// Externals win over a declaration (see docs/architecture/externals.md).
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

// The declared `shared.packages`, before any package is looked up: a package the host provides
// need not be installed.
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

// The normalized config, after the packages an external covers whole are gone. Applied again
// after wildcard mappings expand, so the returned function warns once per declaration across
// calls; a package key and a custom key of one name are two declarations.
export function dropExternalDeclarations(
  externals: readonly string[]
): <T extends Declarations>(config: T) => T {
  const isKept = keeper(externals);
  // `.skip()` never removes a custom key, which is added after the calls.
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
            "leave it out of sharedMappings: skip its paths key, or exclude it in its package's " +
            'secondaries'
        )
      )
    ),
  });
}

// A record goes once `keeps` leaves it no entry point and refuses its own name.
export function keptShared(
  shared: NormalizedSharedDependenciesConfig,
  keeps: (key: string, name: string, custom: boolean) => boolean
): NormalizedSharedDependenciesConfig {
  return Object.fromEntries(
    Object.entries(shared).flatMap(([name, pkg]) => {
      const custom = !!pkg.packageInfo;
      const entryPoints = Object.entries(pkg.entryPoints).filter(([key]) =>
        keeps(key, name, custom)
      );
      if (entryPoints.length === 0 && !keeps(name, name, custom)) return [];
      return [[name, { ...pkg, entryPoints: Object.fromEntries(entryPoints) }]];
    })
  );
}
