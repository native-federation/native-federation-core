import * as path from 'path';
import type { FederationInfo, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { isScript } from '../../utils/script-file.js';
import { lexImports } from '../../utils/lex-imports.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { resolveOutputPath } from '../../utils/output-path.js';

type ChunkImports = Readonly<Record<string, string>>;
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

export function withPublishedChunksCore(
  io: FileReaderPort,
  outputDir: string,
  files: readonly OutputFile[],
  info: FederationInfo,
  relative: boolean
): FederationInfo {
  const chunks = new Set(chunksOf(files));
  const chunkImports = relative ? {} : chunkImportsOf(files);
  const staticImports = readStaticImports(io, outputDir, files, chunkImports);
  const withEagerChunks = <T extends object>(owner: T, roots: readonly string[]): T => {
    const eagerChunks = eagerChunksOf(roots, staticImports, chunks);
    return eagerChunks.length > 0 ? { ...owner, eagerChunks } : owner;
  };

  return {
    ...info,
    exposes: info.exposes.map(e => withEagerChunks(e, [e.outFileName])),
    shared: info.shared.map(s => withEagerChunks(s, Object.values(s.entries))),
    ...(Object.keys(chunkImports).length > 0 && { chunkImports }),
  };
}

export function withPublishedChunks(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  files: readonly OutputFile[],
  info: FederationInfo
): FederationInfo {
  return withPublishedChunksCore(
    nodeIo,
    resolveOutputPath(fedOptions),
    files,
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
