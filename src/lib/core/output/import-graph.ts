import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type {
  FederationInfo,
  FileImports,
  GraphBundle,
  GraphFile,
  ImportGraph,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { EXPOSED_BUNDLE, mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
import { filesByBundle } from '../cache/federation-cache.js';

export const IMPORT_GRAPH_FILE = 'nf-graph.json';

export function importGraph(
  config: Pick<NormalizedFederationConfig, 'platform' | 'shared' | 'sharedMappings'>,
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
  const rows = Object.entries(imports)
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
  const files = Object.fromEntries(rows);

  const buildOf = new Map<string, GraphBundle['build']>([
    ...Object.entries(config.shared).map(
      ([name, pkg]) => [sharedBundleOf(name, pkg, config.platform), pkg.build] as const
    ),
    ...Object.entries(config.sharedMappings).map(
      ([name, pkg]) => [mappingBundleOf(name, pkg), pkg.build ?? 'package'] as const
    ),
    [EXPOSED_BUNDLE, 'exposed'],
  ]);
  const bundles = Object.entries(filesByBundle(cache))
    .map(([name, built]): [string, GraphBundle] => [
      name,
      {
        build: buildOf.get(name)!,
        files: built.map(({ fileName }) => fileName).filter(file => Object.hasOwn(files, file)),
      },
    ])
    .filter(([, bundle]) => bundle.files.length > 0);
  return { files, bundles: Object.fromEntries(bundles) };
}
