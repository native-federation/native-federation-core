import type { BuiltBundle } from '../../domain/core/federation-cache.contract.js';
import type { FileImports, GraphFile } from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';

// `imports` is what each built script imports, by file name.
export function importGraph(
  { federationCache, dev }: Pick<BuildContext, 'federationCache' | 'dev'>,
  imports: Record<string, FileImports>
): Record<string, GraphFile> {
  const { sharedFiles = {}, builtBundles = {} } = federationCache;
  const bundles: (readonly [string, Pick<BuiltBundle, 'files' | 'builtAs'>])[] = [
    ...Object.entries(sharedFiles).map(([bundle, files]) => [bundle, { files }] as const),
    ...Object.entries(builtBundles),
  ];
  const lazy = new Set(Object.values(imports).flatMap(({ dynamic }) => dynamic ?? []));
  const isLazy = (file: string) => lazy.has(`./${file}`) || lazy.has(chunkStem(file));
  return Object.fromEntries(
    bundles.flatMap(([bundle, { files, builtAs }]) =>
      files
        .filter(({ fileName }) => imports[fileName])
        .map(({ fileName }) => [
          fileName,
          {
            bundle,
            // A source file's name, which a production build must not publish.
            ...(dev && builtAs?.[fileName] && isLazy(fileName) && { name: builtAs[fileName] }),
            ...imports[fileName],
          },
        ])
    )
  );
}
