// Specs written against one config per specifier: these convert to and from the normalized
// `shared`, one record per package, so their expectations read as before.
import type {
  NormalizedSharedDependenciesConfig,
  SharedEntry,
} from '../../domain/config/dependency-config.contract.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';
import { byPackage, sharedEntries } from '../shared-entries.js';

export type FlatEntry = Omit<SharedEntry, 'packageName'> & { packageName?: string };

// The package of each key is the npm package it names, unless the entry sets one. A spec may
// leave out what the code under test does not read.
export function clustered(
  flat: Readonly<Record<string, Partial<FlatEntry>>>
): NormalizedSharedDependenciesConfig {
  return byPackage(
    Object.entries(flat).map(
      ([key, entry]) =>
        [
          key,
          {
            ...entry,
            packageName: entry.packageName ?? inferPackageFromSecondary(key),
          } as SharedEntry,
        ] as const
    )
  );
}

export function flattened(
  shared: NormalizedSharedDependenciesConfig
): Record<string, Omit<SharedEntry, 'packageName'>> {
  return Object.fromEntries(
    Object.entries(sharedEntries(shared)).map(([key, { packageName: _packageName, ...entry }]) => [
      key,
      entry,
    ])
  );
}
