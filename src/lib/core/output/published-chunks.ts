import * as path from 'path';
import type {
  BundleChunks,
  FederationInfo,
  OutputFile,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { isScript } from '../../utils/script-file.js';
import { lexImports } from '../../utils/lex-imports.js';
import { EXPOSED_BUNDLE } from '../../utils/normalize.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { resolveOutputPath } from '../../utils/output-path.js';

type ChunkImports = Readonly<Record<string, string>>;
type BundleFiles = Readonly<Record<string, readonly OutputFile[]>>;
type StaticImports = (fileName: string) => readonly string[];

const chunksOf = (files: readonly OutputFile[]): string[] =>
  files
    .filter(file => file.chunk)
    .map(file => file.fileName)
    .sort();

// The bare name the built code imports each chunk by with `chunkFiles.relative: false`.
export const chunkImportsOf = (files: readonly OutputFile[]): Record<string, string> =>
  Object.fromEntries(chunksOf(files).map(file => [chunkStem(file), file]));

// The build's own scripts a file imports statically. Any other bare specifier is resolved by the
// import map, possibly to another build's file, so it is left out.
export function readStaticImports(
  io: FileReaderPort,
  outputDir: string,
  files: readonly OutputFile[],
  chunkImports: ChunkImports
): StaticImports {
  const scripts = new Set(files.map(f => f.fileName).filter(isScript));
  const memo = new Map<string, readonly string[]>();

  const resolve = (specifier: string): string[] => {
    if (Object.hasOwn(chunkImports, specifier)) return [chunkImports[specifier]!];
    const fileName = path.posix.normalize(specifier);
    return specifier.startsWith('./') && scripts.has(fileName) ? [fileName] : [];
  };

  const read = (fileName: string): string[] => {
    const filePath = path.join(outputDir, fileName);
    if (!scripts.has(fileName) || !io.exists(filePath)) return [];
    try {
      return lexImports(io.readText(filePath), fileName).flatMap(imp =>
        imp.d === -1 && imp.n !== undefined ? resolve(imp.n) : []
      );
    } catch {
      // validateBareImports reports it.
      return [];
    }
  };

  return fileName => {
    const imports = memo.get(fileName) ?? read(fileName);
    memo.set(fileName, imports);
    return imports;
  };
}

// The chunks the owner's roots import statically, also through another owner's entry, which that
// owner publishes itself.
export function eagerChunksOf(
  roots: readonly string[],
  staticImports: StaticImports,
  chunks: ReadonlySet<string>
): string[] {
  const reached = new Set(roots);
  // A Set yields what is added while it is iterated.
  for (const file of reached) staticImports(file).forEach(dep => reached.add(dep));
  return [...reached].filter(file => chunks.has(file)).sort();
}

const entryFiles = (packages: readonly SharedInfo[]) =>
  packages.flatMap(({ entries }) => Object.values(entries));

function chunksByBundle(
  bundles: BundleFiles,
  { shared, exposes, integrity }: FederationInfo,
  eagerOf: (entries: readonly string[]) => string[]
): Record<string, BundleChunks> {
  const bundleOf = new Map<string, string>();
  const repeated = new Set<string>();
  for (const [bundle, files] of Object.entries(bundles)) {
    for (const { fileName } of files) {
      const first = bundleOf.get(fileName) ?? bundle;
      if (first !== bundle) repeated.add(fileName);
      bundleOf.set(fileName, first);
    }
  }
  const packagesOf = new Map<string | undefined, SharedInfo[]>();
  for (const record of shared) {
    const bundle = bundleOf.get(entryFiles([record])[0]!);
    packagesOf.set(bundle, [...(packagesOf.get(bundle) ?? []), record]);
  }

  const chunks: Record<string, BundleChunks> = {};
  for (const [bundle, files] of Object.entries(bundles)) {
    const packages = packagesOf.get(bundle);
    if (!packages) continue;
    const eager = eagerOf(entryFiles(packages.filter(({ preload }) => preload)));
    const listed = new Set([...entryFiles(packages), ...eager]);
    // Two chunks of one bundle with the same content are one file, reported twice.
    const other = [...new Set(files.map(({ fileName }) => fileName))]
      .filter(file => integrity?.[file] && !repeated.has(file) && !listed.has(file))
      .sort();
    // Without a row, a package counts as built alone.
    const isHashedPool = integrity && packages.length > 1;
    if (!isHashedPool && eager.length + other.length === 0) continue;
    chunks[bundle] = {
      packages: packages.map(({ packageName }) => packageName),
      ...(eager.length > 0 && { eager }),
      ...(other.length > 0 && { other }),
    };
  }
  const lists = exposes
    .map(({ key, outFileName }) => [key, eagerOf([outFileName])] as const)
    .filter(([, eager]) => eager.length > 0);
  if (lists.length > 0) chunks[EXPOSED_BUNDLE] = { exposes: Object.fromEntries(lists) };
  return chunks;
}

export function withPublishedChunksCore(
  io: FileReaderPort,
  outputDir: string,
  bundles: BundleFiles,
  info: FederationInfo,
  relative: boolean
): FederationInfo {
  const files = Object.values(bundles).flat();
  const chunkFiles = new Set(chunksOf(files));
  const chunkImports = relative ? {} : chunkImportsOf(files);
  const staticImports = readStaticImports(io, outputDir, files, chunkImports);
  const chunks = chunksByBundle(bundles, info, entries =>
    eagerChunksOf(entries, staticImports, chunkFiles)
  );

  return {
    ...info,
    ...(Object.keys(chunks).length > 0 && { chunks }),
    ...(Object.keys(chunkImports).length > 0 && { chunkImports }),
  };
}

export function withPublishedChunks(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  bundles: BundleFiles,
  info: FederationInfo
): FederationInfo {
  return withPublishedChunksCore(
    nodeIo,
    resolveOutputPath(fedOptions),
    bundles,
    info,
    config.chunkFiles.relative
  );
}

export function assertNoChunkNameCollision(
  config: NormalizedFederationConfig,
  info: FederationInfo
): void {
  if (!info.chunkImports) return;
  const taken = new Set([...info.shared.flatMap(s => Object.keys(s.entries)), ...config.externals]);
  const clash = Object.entries(info.chunkImports).find(([specifier]) => taken.has(specifier));
  if (clash) {
    throw new Error(
      `The chunk '${clash[1]}' is imported as '${clash[0]}', which is also a shared, mapped or ` +
        'external name (chunkFiles.relative: false). Set chunkFiles.prefix so chunk names ' +
        'cannot match it.'
    );
  }
}
