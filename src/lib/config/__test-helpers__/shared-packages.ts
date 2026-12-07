// Specs written against one config per specifier: these convert to and from the normalized
// `shared`, one record per package, so their expectations read as before.
import type {
  NormalizedSecondaries,
  NormalizedSharedDependenciesConfig,
  SharedEntry,
} from '../../domain/config/dependency-config.contract.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';
import { sharedEntries } from '../shared-entries.js';

export type FlatEntry = Omit<SharedEntry, 'packageName'> & {
  packageName?: string;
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
    const { packageName = inferPackageFromSecondary(key), prune, secondaries, ...pkg } = entry;
    const record = (shared[packageName] ??= {
      ...(pkg as Omit<SharedEntry, 'packageName' | 'prune'>),
      secondaries: secondaries ?? DEFAULT_SECONDARIES,
      entryPoints: {},
    });
    record.entryPoints[key] = prune === false ? { prune } : {};
  }
  return shared;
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
