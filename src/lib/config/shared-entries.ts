import type {
  NormalizedSharedDependenciesConfig,
  NormalizedSharedPackage,
} from '../domain/config/dependency-config.contract.js';

// `shared` is a plain object keyed by name, so `shared['constructor']` would find a prototype member.
export const sharedPackage = (
  shared: NormalizedSharedDependenciesConfig,
  name: string
): NormalizedSharedPackage | undefined => (Object.hasOwn(shared, name) ? shared[name] : undefined);

export function keptShared(
  shared: NormalizedSharedDependenciesConfig,
  keeps: (key: string, name: string, custom: boolean) => boolean
): NormalizedSharedDependenciesConfig {
  return Object.fromEntries(
    Object.entries(shared).flatMap(([name, pkg]) => {
      const custom = !!pkg.custom;
      const entryPoints = Object.entries(pkg.entryPoints).filter(([key]) =>
        keeps(key, name, custom)
      );
      if (entryPoints.length === 0 && !keeps(name, name, custom)) return [];
      return [[name, { ...pkg, entryPoints: Object.fromEntries(entryPoints) }]];
    })
  );
}
