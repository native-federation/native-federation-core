// Specs written against one config per specifier: these convert to and from the normalized
// `shared`, one record per package, so their expectations read as before.
import type {
  NormalizedSecondaries,
  NormalizedSharedDependenciesConfig,
  NormalizedSharedPackage,
} from '../../domain/config/dependency-config.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { sharedVersions } from '../share-utils.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';

type PackageFields = Omit<NormalizedSharedPackage, 'entryPoints' | 'secondaries'>;

export type FlatEntry = PackageFields & {
  // What the package is pinned at, with `requiredVersion` as its range.
  version?: string;

  packageName?: string;
  prune?: false;
  secondaries?: NormalizedSecondaries;
};

export const DEFAULT_SECONDARIES: NormalizedSecondaries = {
  prune: true,
  include: [],
  exclude: [],
};

// The package of each key is the npm package it names, unless the entry sets one; the first entry
// of a package gives its config. A spec may leave out what the code under test does not read.
export function clustered(
  flat: Readonly<Record<string, Partial<FlatEntry>>>
): NormalizedSharedDependenciesConfig {
  const shared: NormalizedSharedDependenciesConfig = {};
  for (const [key, entry] of Object.entries(flat)) {
    const {
      packageName = inferPackageFromSecondary(key),
      prune,
      secondaries,
      version = '1.0.0',
      requiredVersion,
      ...pkg
    } = entry;
    const record = (shared[packageName] ??= {
      ...(pkg as PackageFields),
      requiredVersion: { version, declared: requiredVersion as string },
      secondaries: secondaries ?? DEFAULT_SECONDARIES,
      entryPoints: {},
    });
    record.entryPoints[key] = prune === false ? { prune } : {};
  }
  return shared;
}

// With `repo`, each package as its record would name it: the versions installed now.
export function flattened(
  shared: NormalizedSharedDependenciesConfig,
  repo?: PackageJsonRepository
): Record<string, Omit<FlatEntry, 'packageName' | 'secondaries'>> {
  return Object.fromEntries(
    Object.entries(shared).flatMap(([name, { entryPoints, secondaries: _secondaries, ...pkg }]) =>
      Object.entries(entryPoints).map(([key, entry]) => [
        key,
        { ...pkg, ...(repo && sharedVersions(name, pkg, repo)), ...entry },
      ])
    )
  );
}
