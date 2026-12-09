import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { UsedDependencies } from '../domain/utils/used-dependencies.contract.js';
import { type MappingCollector, mappingCollector } from './mapping-utils.js';
import { packageOfEntry } from './select-mappings.js';
import {
  addExpansion,
  isWildcardMapping,
  type MappingExpansionContext,
} from './expand-mappings.js';
import { logger } from '../utils/logger.js';

// The mapping half of the 4.x prune; the package half is publishedPackages.
export function pruneMappings(
  usedDependencies: UsedDependencies,
  config: UnresolvedFederationConfig,
  ctx: MappingExpansionContext
): UnresolvedFederationConfig {
  const merged = keptMappings(config, ctx);
  for (const [specifier, file] of Object.entries(usedDependencies.internal)) {
    merged.add(specifier, file, usedDependencies.internalKeys.get(specifier)!);
  }
  const sharedMappings = merged.mappings;

  // Legitimate often enough to warn rather than throw, but invisible otherwise: the build
  // succeeds and only surfaces as a runtime NG0201, far from the cause.
  warnOnUnresolvableSubpaths(usedDependencies.mappingImports, new Set(Object.keys(sharedMappings)));

  if (Object.keys(config.sharedMappings).length > 0 && Object.keys(sharedMappings).length === 0) {
    logger.warn(
      'No shared mapping is reachable from the entry points, so remoteEntry.json will ship ' +
        "without this workspace's libraries. Disable 'ignoreUnusedDeps' to publish them anyway."
    );
  }

  return { ...config, sharedMappings };
}

// An external covers its subpaths (matchesName), so the import stays bare, but the import map
// only has a key for the mapping itself, so the import fails at runtime.
function warnOnUnresolvableSubpaths(
  specifiers: ReadonlyMap<string, string> | undefined,
  published: ReadonlySet<string>
): void {
  for (const [specifier, importer] of specifiers ?? []) {
    if (published.has(specifier)) continue;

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

// Mappings kept unreached: until each package lists what it publishes, any `include` keeps every
// entry of its package, and `glob` expands its `*` entries on disk.
function keptMappings(
  config: UnresolvedFederationConfig,
  ctx: MappingExpansionContext
): MappingCollector {
  const kept = mappingCollector(Object.keys(config.sharedMappings));
  const packageOf = packageOfEntry(config.mappingPackages);

  for (const [mappedImport, mappedPath] of Object.entries(config.sharedMappings)) {
    const { secondaries } = packageOf(mappedImport);
    if (!secondaries?.include?.length) continue;

    if (!isWildcardMapping(mappedPath, mappedImport)) {
      kept.add(mappedImport, mappedPath, mappedImport);
      continue;
    }

    // A wildcard is a pattern, not an entry point: unexpanded, the bundler gets a path with '*'.
    if (!secondaries.glob) {
      logger.warn(
        `Mapping '${mappedImport}' includes secondaries, but a * mapping needs 'secondaries: { glob: true }' to keep entries nothing imports; only imported ones are published.`
      );
      continue;
    }

    addExpansion(kept, mappedPath, mappedImport, ctx);
  }

  return kept;
}
