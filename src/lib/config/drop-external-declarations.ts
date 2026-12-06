import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import { matchesExternal } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

// Externals win over a declaration (see docs/architecture/externals.md). Applied again after
// wildcard mappings expand, so the returned function warns once per name across calls.
export function dropExternalDeclarations(
  externals: readonly string[]
): <T extends Declarations>(config: T) => T {
  const warned = new Set<string>();
  const keep = <V>(declared: Record<string, V>, field: string): Record<string, V> =>
    Object.fromEntries(
      Object.entries(declared).filter(([name]) => {
        const external = externals.find(pattern => matchesExternal(name, pattern));
        if (external === undefined) return true;
        if (!warned.has(name)) {
          warned.add(name);
          logger.warn(
            `'${name}' is declared in ${field} but matches the external '${external}'; externals ` +
              'win, so it is not built or published. Add it to `skip` to silence this.'
          );
        }
        return false;
      })
    );
  return config => ({
    ...config,
    shared: keep(config.shared, 'shared'),
    sharedMappings: keep(config.sharedMappings, 'sharedMappings'),
  });
}
