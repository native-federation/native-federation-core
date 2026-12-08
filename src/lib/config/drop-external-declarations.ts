import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';
import { subpathOf } from '../utils/normalize.js';

type Declarations = Pick<UnresolvedFederationConfig, 'shared' | 'sharedMappings'>;

export interface ExternalsDropper {
  <T extends Declarations>(config: T): T;
  // The declared `shared.packages`, before any package is looked up.
  packages<C>(packages: Record<string, C>): Record<string, C>;
}

// Externals win over a declaration (see docs/architecture/externals.md). Applied again after
// wildcard mappings expand, so the returned function warns once per name across calls.
export function dropExternalDeclarations(externals: readonly string[]): ExternalsDropper {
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
  // `.skip()` never removes a custom key, which is added after the calls; a subpath of a package
  // the externals cover whole is silenced by leaving the package out.
  const leaveOutShared = (name: string, key: string, custom: boolean): string => {
    if (custom) return 'remove it from .custom(), or from shared.custom in a hand-written map';
    if (key === name || externals.some(pattern => matchesName(name, pattern))) {
      return `leave '${name}' out of shared, e.g. with fromPackageJson(...).skip(['${name}'])`;
    }
    return `exclude it with secondaries: { exclude: ['${subpathOf(key)}'] } on '${name}'`;
  };
  const drop = <T extends Declarations>(config: T): T => ({
    ...config,
    shared: Object.fromEntries(
      Object.entries(config.shared).flatMap(([name, pkg]) => {
        const leaveOut = (key: string) => leaveOutShared(name, key, !!pkg.packageInfo);
        const entryPoints = Object.entries(pkg.entryPoints).filter(([key]) =>
          isKept(key, 'shared', leaveOut(key))
        );
        if (entryPoints.length === 0 && !isKept(name, 'shared', leaveOut(name))) return [];
        return [[name, { ...pkg, entryPoints: Object.fromEntries(entryPoints) }]];
      })
    ),
    sharedMappings: Object.fromEntries(
      Object.entries(config.sharedMappings).filter(([name]) =>
        isKept(name, 'sharedMappings', `leave it out with fromTsConfig(...).skip(['${name}'])`)
      )
    ),
  });
  return Object.assign(drop, {
    packages: <C>(packages: Record<string, C>) =>
      Object.fromEntries(
        Object.entries(packages).filter(([name]) =>
          isKept(name, 'shared', leaveOutShared(name, name, false))
        )
      ),
  });
}
