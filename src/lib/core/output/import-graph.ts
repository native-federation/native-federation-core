import type { FileImports, GraphFile } from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { filesByBundle } from '../cache/federation-cache.js';

export const IMPORT_GRAPH_FILE = 'nf-graph.json';

// `imports` is what each built script imports, by file name.
export function importGraph(
  { federationCache: cache, dev }: Pick<BuildContext, 'federationCache' | 'dev'>,
  imports: Record<string, FileImports>
): Record<string, GraphFile> {
  const bundleOf = new Map(
    Object.entries(filesByBundle(cache)).flatMap(([bundle, files]) =>
      files.map(({ fileName }) => [fileName, bundle] as const)
    )
  );
  const builtAs: Record<string, string> = Object.assign(
    {},
    ...Object.values(cache.builtBundles ?? {}).map(built => built.builtAs)
  );
  const lazy = new Set(Object.values(imports).flatMap(({ dynamic }) => dynamic ?? []));
  const isLazy = (file: string) => lazy.has(`./${file}`) || lazy.has(chunkStem(file));
  return Object.fromEntries(
    Object.entries(imports).map(([file, fileImports]) => [
      file,
      {
        bundle: bundleOf.get(file)!,
        // Can show a source file's name.
        ...(dev && builtAs[file] && isLazy(file) && { name: builtAs[file] }),
        ...fileImports,
      },
    ])
  );
}
