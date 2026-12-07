import type {
  NormalizedSharedDependenciesConfig,
  SharedEntry,
} from '../domain/config/dependency-config.contract.js';

export function sharedEntries(
  shared: NormalizedSharedDependenciesConfig
): Record<string, SharedEntry> {
  return Object.fromEntries(
    Object.entries(shared).flatMap(
      ([packageName, { entryPoints, secondaries: _secondaries, ...pkg }]) =>
        Object.entries(entryPoints).map(([specifier, entry]) => [
          specifier,
          { ...pkg, ...entry, packageName },
        ])
    )
  );
}
