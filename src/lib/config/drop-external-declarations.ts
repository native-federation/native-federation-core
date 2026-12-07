import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

// Externals win over a declaration (see docs/architecture/externals.md). Applied again after
// wildcard mappings expand, so the returned function warns once per name across calls.
export function dropExternalDeclarations(
  externals: readonly string[]
): <T extends Declarations>(config: T) => T {
  const warned = new Set<string>();
  const isKept = (name: string, field: string): boolean => {
    const external = externals.find(pattern => matchesName(name, pattern));
    if (external === undefined) return true;
    if (!warned.has(name)) {
      warned.add(name);
      logger.warn(
        `'${name}' is declared in ${field} but matches the external '${external}'; externals ` +
          'win, so it is not built or published. Add it to `skip` to silence this.'
      );
    }
    return false;
  };
  return config => ({
    ...config,
    shared: Object.fromEntries(
      Object.entries(config.shared).flatMap(([name, pkg]) => {
        const entryPoints = Object.entries(pkg.entryPoints).filter(([key]) =>
          isKept(key, 'shared')
        );
        if (entryPoints.length === 0 && !isKept(name, 'shared')) return [];
        return [[name, { ...pkg, entryPoints: Object.fromEntries(entryPoints) }]];
      })
    ),
    sharedMappings: Object.fromEntries(
      Object.entries(config.sharedMappings).filter(([name]) => isKept(name, 'sharedMappings'))
    ),
  });
}
