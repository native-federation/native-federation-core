import type { FederationCache } from '../../domain/core/federation-cache.contract.js';
import type { FileImports, GraphFile } from '../../domain/core/federation-info.contract.js';

// `imports` is what each built script imports, by file name.
export function importGraph(
  { sharedFiles = {}, builtBundles = {} }: FederationCache,
  imports: Record<string, FileImports>
): Record<string, GraphFile> {
  const bundles = [
    ...Object.entries(sharedFiles),
    ...Object.entries(builtBundles).map(([bundle, { files }]) => [bundle, files] as const),
  ];
  return Object.fromEntries(
    bundles.flatMap(([bundle, files]) =>
      files
        .filter(({ fileName }) => imports[fileName])
        .map(({ fileName, chunk }) => [
          fileName,
          { bundle, ...(chunk && { chunk }), ...imports[fileName] },
        ])
    )
  );
}
