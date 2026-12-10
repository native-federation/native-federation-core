import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';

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
  const sharedMappings = Object.values(config.sharedMappings).flatMap(pkg =>
    Object.keys(pkg.entryPoints)
  );
  const bareImports = [...shared, ...sharedMappings, ...config.externals];
  return bareImports;
}
