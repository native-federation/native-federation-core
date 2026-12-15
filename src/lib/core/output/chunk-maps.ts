import * as path from 'path';
import type { ImportSpecifier } from 'es-module-lexer/minimal';
import type { ChunkImport, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { isScript } from '../../utils/script-file.js';
import { lexImports } from '../../utils/lex-imports.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { resolveOutputPath } from '../../utils/output-path.js';

interface FileImports {
  static: readonly string[];
  dynamic: readonly string[];
}

type ImportGraph = (fileName: string) => FileImports;

function closure(roots: readonly string[], next: (fileName: string) => readonly string[]) {
  const seen = new Set(roots);
  const queue = [...roots];
  const reached = new Set<string>();

  while (queue.length > 0) {
    for (const dep of next(queue.pop()!)) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      reached.add(dep);
      queue.push(dep);
    }
  }

  return reached;
}

// Every chunk the owner's roots reach, also through another owner's entry; that entry is no chunk
// and is listed by its own owner.
export function ownerChunks(
  roots: readonly string[],
  graph: ImportGraph,
  chunkFiles: ReadonlySet<string>,
  bareChunks: boolean
): ChunkImport[] | undefined {
  const staticClosure = closure(roots, f => graph(f).static);
  const all = closure(roots, f => {
    const g = graph(f);
    return [...g.static, ...g.dynamic];
  });
  const listed = [...all].filter(file => chunkFiles.has(file)).sort();
  if (listed.length === 0) return undefined;

  return listed.map((file): ChunkImport => {
    const eager = staticClosure.has(file) ? 1 : 0;
    return bareChunks ? [eager, file, chunkStem(file)] : [eager, file];
  });
}

export function allChunkImports(info: DenseFederationInfo): ChunkImport[] {
  return [...info.exposes, ...info.shared].flatMap(owner => owner.chunks ?? []);
}

// The chunk imports an import map resolves: core writes a specifier only when it is bare.
export function bareChunkImports(
  info: DenseFederationInfo
): Array<[specifier: string, file: string]> {
  return allChunkImports(info).flatMap(([, file, specifier]) =>
    specifier === undefined ? [] : [[specifier, file] as [string, string]]
  );
}

// Under features.chunksInImportMap a chunk's stem is a key in the owner's import map scope.
export function assertNoChunkNameCollision(
  config: NormalizedFederationConfig,
  info: DenseFederationInfo
): void {
  const bare = bareChunkImports(info);
  if (bare.length === 0) return;
  const taken = new Set([...info.shared.flatMap(s => Object.keys(s.entries)), ...config.externals]);
  const clash = bare.find(([specifier]) => taken.has(specifier));
  if (clash) {
    throw new Error(
      `The chunk '${clash[1]}' is imported as '${clash[0]}', which is also a shared, mapped or ` +
        'external name (features.chunksInImportMap). Set chunkNames.filePrefix so chunk names ' +
        'cannot match it.'
    );
  }
}

// Edges are imports between this build's own scripts: relative ones, and under `bareChunks` the
// stems of its chunks. Any other bare specifier is resolved by the import map, possibly to another
// build's file, so the walk stops there. A non-literal `import(x)` is no edge: bundlers split only
// on literal ones.
export function readImportGraph(
  io: FileReaderPort,
  outputDir: string,
  files: readonly OutputFile[],
  bareChunks: boolean
): ImportGraph {
  const scripts = new Set(files.map(f => f.fileName).filter(isScript));
  const byBareName = new Map(
    bareChunks ? files.filter(f => f.chunk).map(f => [chunkStem(f.fileName), f.fileName]) : []
  );
  const memo = new Map<string, FileImports>();
  const none: FileImports = { static: [], dynamic: [] };

  const resolve = (specifier: string): string | undefined => {
    if (!specifier.startsWith('./')) return byBareName.get(specifier);
    const fileName = path.posix.normalize(specifier);
    return scripts.has(fileName) ? fileName : undefined;
  };

  const resolveAll = (imports: readonly ImportSpecifier[]) =>
    imports.map(imp => resolve(imp.n!)).filter((dep): dep is string => dep !== undefined);

  const read = (fileName: string): FileImports => {
    const filePath = path.join(outputDir, fileName);
    if (!scripts.has(fileName) || !io.exists(filePath)) return none;
    try {
      const imports = lexImports(io.readText(filePath), fileName).filter(
        imp => imp.n !== undefined
      );
      return {
        static: resolveAll(imports.filter(imp => imp.d === -1)),
        // d === -2 is import.meta, not an import.
        dynamic: resolveAll(imports.filter(imp => imp.d > -1)),
      };
    } catch {
      // validateBareImports reports it.
      return none;
    }
  };

  return fileName => {
    let imports = memo.get(fileName);
    if (!imports) {
      imports = read(fileName);
      memo.set(fileName, imports);
    }
    return imports;
  };
}

export function withChunkMapsCore(
  io: FileReaderPort,
  outputDir: string,
  files: readonly OutputFile[],
  federationInfo: DenseFederationInfo,
  bareChunks: boolean
): DenseFederationInfo {
  const chunkFiles = new Set(files.filter(f => f.chunk).map(f => f.fileName));
  const graph = readImportGraph(io, outputDir, files, bareChunks);
  const withChunks = <T extends object>(owner: T, roots: readonly string[]): T => {
    const chunks = ownerChunks(roots, graph, chunkFiles, bareChunks);
    return chunks ? { ...owner, chunks } : owner;
  };

  return {
    ...federationInfo,
    exposes: federationInfo.exposes.map(e => withChunks(e, [e.outFileName])),
    shared: federationInfo.shared.map(s => withChunks(s, Object.values(s.entries))),
  };
}

export function withChunkMaps(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  files: readonly OutputFile[],
  federationInfo: DenseFederationInfo
): DenseFederationInfo {
  return withChunkMapsCore(
    nodeIo,
    resolveOutputPath(fedOptions),
    files,
    federationInfo,
    config.features.chunksInImportMap
  );
}
