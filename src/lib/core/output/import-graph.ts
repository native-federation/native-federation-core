import type {
  FederationInfo,
  FileImports,
  GraphFile,
  ImportGraph,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';

export const IMPORT_GRAPH_FILE = 'nf-graph.json';

// `imports` is what each built script imports, by file name.
export function importGraph(
  { federationCache: cache, dev }: Pick<BuildContext, 'federationCache' | 'dev'>,
  { shared, exposes }: Pick<FederationInfo, 'shared' | 'exposes'>,
  outputFiles: readonly OutputFile[],
  imports: Record<string, FileImports>
): ImportGraph {
  const listed = new Set([
    ...shared.flatMap(({ entries }) => Object.values(entries)),
    ...exposes.map(({ outFileName }) => outFileName),
    ...outputFiles.filter(({ chunk }) => chunk).map(({ fileName }) => fileName),
  ]);
  const builtAs: Record<string, string> = Object.assign(
    {},
    ...Object.values(cache.builtBundles ?? {}).map(built => built.builtAs)
  );
  const lazy = new Set(Object.values(imports).flatMap(({ dynamic }) => dynamic ?? []));
  const isLazy = (file: string) => lazy.has(`./${file}`) || lazy.has(chunkStem(file));
  const files = Object.entries(imports)
    // An asset, such as a worker, is reached by no import, and its name can show a source file's.
    .filter(([file]) => listed.has(file))
    .map(([file, fileImports]): [string, GraphFile] => [
      file,
      {
        // Can show a source file's name.
        ...(dev && builtAs[file] && isLazy(file) && { name: builtAs[file] }),
        ...fileImports,
      },
    ]);
  return { files: Object.fromEntries(files) };
}
