import type {
  NormalizedSharedDependenciesConfig,
  NormalizedSharedPackage,
  SharedEntry,
} from '../domain/config/dependency-config.contract.js';

// `shared` is a plain object keyed by name, so `shared['constructor']` would find a prototype member.
export const sharedPackage = (
  shared: NormalizedSharedDependenciesConfig,
  name: string
): NormalizedSharedPackage | undefined => (Object.hasOwn(shared, name) ? shared[name] : undefined);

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
