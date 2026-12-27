import type { MappingPackageConfig } from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import type { MappingLookup } from '../select-mappings.js';
import { normalizeSecondaries } from '../package-secondaries.js';
import { isPublished } from './published-packages.js';
import { logger } from '../../utils/logger.js';
import { matchesName } from '../../utils/path-patterns.js';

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

// Legitimate often enough to warn rather than throw.
export function warnOnPublishedMappings(
  table: ImportToPath,
  published: ImportToPath,
  mappingImports: ReadonlyMap<string, string>,
  externals: readonly string[]
): void {
  warnOnUnresolvableSubpaths(mappingImports, new Set(Object.keys(published)), externals);

  if (Object.keys(table).length > 0 && Object.keys(published).length === 0) {
    logger.warn(
      'No shared mapping is reachable from the entry points, so remoteEntry.json will ship ' +
        "without this workspace's libraries. To publish one anyway, list it in its package's " +
        'secondaries.include.'
    );
  }
}

function warnOnUnresolvableSubpaths(
  specifiers: ReadonlyMap<string, string>,
  published: ReadonlySet<string>,
  externals: readonly string[]
): void {
  for (const [specifier, importer] of specifiers) {
    if (published.has(specifier) || externals.some(e => matchesName(specifier, e))) continue;

    for (let i = specifier.lastIndexOf('/'); i > 0; i = specifier.lastIndexOf('/', i - 1)) {
      const mapping = specifier.slice(0, i);
      if (!published.has(mapping)) continue;

      logger.warn(
        `'${importer}' imports '${specifier}', a subpath of the shared mapping '${mapping}'. ` +
          `The bundler keeps it external, but the import map cannot resolve it. Import a ` +
          `mapping by its exact name instead.`
      );
      break;
    }
  }
}
