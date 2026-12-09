import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import type { UsedDependencies } from '../domain/utils/used-dependencies.contract.js';
import { logger } from '../utils/logger.js';

// The mapping half of the prune, once publishedMappings has decided; the package half is
// publishedPackages.
export function pruneMappings(
  usedDependencies: UsedDependencies,
  config: UnresolvedFederationConfig,
  sharedMappings: ImportToPath
): UnresolvedFederationConfig {
  // Legitimate often enough to warn rather than throw, but invisible otherwise: the build
  // succeeds and only surfaces as a runtime NG0201, far from the cause.
  warnOnUnresolvableSubpaths(usedDependencies.mappingImports, new Set(Object.keys(sharedMappings)));

  if (Object.keys(config.sharedMappings).length > 0 && Object.keys(sharedMappings).length === 0) {
    logger.warn(
      'No shared mapping is reachable from the entry points, so remoteEntry.json will ship ' +
        "without this workspace's libraries. To publish one anyway, list it in its package's " +
        'secondaries.include.'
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
