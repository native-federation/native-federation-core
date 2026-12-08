import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';
import { subpathOf } from './discovery/published-packages.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

// Externals win over a declaration (see docs/architecture/externals.md). Applied again after
// wildcard mappings expand, so the returned function warns once per name across calls.
export function dropExternalDeclarations(
  externals: readonly string[]
): <T extends Declarations>(config: T) => T {
  const warned = new Set<string>();
  const isKept = (name: string, field: string, leaveOut: string): boolean => {
    const external = externals.find(pattern => matchesName(name, pattern));
    if (external === undefined) return true;
    if (!warned.has(name)) {
      warned.add(name);
      logger.warn(
        `'${name}' is declared in ${field} but matches the external '${external}'; externals ` +
          `win, so it is not built or published. To silence this, ${leaveOut}.`
      );
    }
    return false;
  };
  // A subpath of a package the externals cover whole is silenced by skipping the package.
  const leaveOutShared = (name: string, key: string) =>
    key === name || externals.some(pattern => matchesName(name, pattern))
      ? `leave it out with fromPackageJson(...).skip(['${name}'])`
      : `exclude it with fromPackageJson(...).patch(['${name}'], ` +
        `{ secondaries: { exclude: ['${subpathOf(key)}'] } })`;
  return config => ({
    ...config,
    shared: Object.fromEntries(
      Object.entries(config.shared).flatMap(([name, pkg]) => {
        const entryPoints = Object.entries(pkg.entryPoints).filter(([key]) =>
          isKept(key, 'shared', leaveOutShared(name, key))
        );
        if (entryPoints.length === 0 && !isKept(name, 'shared', leaveOutShared(name, name)))
          return [];
        return [[name, { ...pkg, entryPoints: Object.fromEntries(entryPoints) }]];
      })
    ),
    sharedMappings: Object.fromEntries(
      Object.entries(config.sharedMappings).filter(([name]) =>
        isKept(name, 'sharedMappings', `leave it out with fromTsConfig(...).skip(['${name}'])`)
      )
    ),
  });
}
