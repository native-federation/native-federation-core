import type { MappingPackageConfig } from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import type { MappingLookup } from '../select-mappings.js';
import { normalizeSecondaries } from '../package-secondaries.js';
import { isPublished } from './published-packages.js';

// The rule of a shared package over full names. A package is the lookup's, so each match of a `*`
// packages key is reached only by itself and `prune: false` widens nothing there.
export function publishedMappings(
  reached: ImportToPath,
  listed: ImportToPath,
  lookup: MappingLookup<MappingPackageConfig>
): ImportToPath {
  const reachedPackages = new Set(Object.keys(reached).map(s => lookup(s)!.packageName));
  const published: ImportToPath = {};
  for (const [specifier, file] of Object.entries({ ...listed, ...reached })) {
    const match = lookup(specifier)!;
    const policy = normalizeSecondaries(match.packageKey, match.package.secondaries);
    const isReached = {
      entry: Object.hasOwn(reached, specifier),
      package: reachedPackages.has(match.packageName),
    };
    if (isPublished(specifier, policy, isReached)) published[specifier] = file;
  }
  return published;
}
