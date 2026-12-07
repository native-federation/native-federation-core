import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { mappingEntries } from '../../config/mapping-utils.js';

export function getBareImports(config: NormalizedFederationConfig): string[] {
  // A package name covers its subpaths, so an entry point it does not publish, its main entry
  // included, stays bare too.
  const shared = [
    ...new Set(
      Object.entries(config.shared).flatMap(([name, { entryPoints }]) => [
        name,
        ...Object.keys(entryPoints),
      ])
    ),
  ];
  const sharedMappings = mappingEntries(config.sharedMappings).map(e => e.specifier);
  const bareImports = [...shared, ...sharedMappings, ...config.externals];
  return bareImports;
}
