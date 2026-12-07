import type {
  NormalizedSharedDependenciesConfig,
  SharedEntry,
} from '../domain/config/dependency-config.contract.js';

export function sharedEntries(
  shared: NormalizedSharedDependenciesConfig
): Record<string, SharedEntry> {
  return Object.fromEntries(
    Object.entries(shared).flatMap(([packageName, { entryPoints, ...pkg }]) =>
      Object.entries(entryPoints).map(([specifier, entry]) => [
        specifier,
        { ...pkg, ...entry, packageName },
      ])
    )
  );
}

// Each entry joins its package's record, the first of a package giving the package's config.
export function byPackage(
  entries: Iterable<readonly [string, SharedEntry]>
): NormalizedSharedDependenciesConfig {
  const shared: NormalizedSharedDependenciesConfig = {};
  for (const [specifier, entry] of entries) {
    const { packageName, platform, packageInfo, prune, ...pkg } = entry;
    const record = (shared[packageName] ??= { ...pkg, entryPoints: {} });
    record.entryPoints[specifier] = {
      platform,
      ...(packageInfo && { packageInfo }),
      ...(prune === false && { prune }),
    };
  }
  return shared;
}
