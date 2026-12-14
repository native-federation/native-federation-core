import * as path from 'path';
import type { ImportSpecifier } from 'es-module-lexer/minimal';
import type { ChunkImport, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { chunkSpecifier } from '../../domain/core/chunk.js';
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

export function ownerChunks(
  roots: readonly string[],
  graph: ImportGraph,
  bare: boolean
): ChunkImport[] | undefined {
  const eager = closure(roots, f => graph(f).static);
  const all = closure(roots, f => {
    const g = graph(f);
    return [...g.static, ...g.dynamic];
  });
  if (all.size === 0) return undefined;

  return [...all]
    .map((file): ChunkImport => [
      chunkSpecifier(file, bare),
      file,
      eager.has(file) ? 'eager' : 'lazy',
    ])
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

export function allChunkImports(info: DenseFederationInfo): ChunkImport[] {
  return [...info.exposes, ...info.shared].flatMap(owner => owner.chunks ?? []);
}

// Under features.chunksInImportMap a chunk's stem is a key in the owner's import map scope.
export function assertNoChunkNameCollision(
  config: NormalizedFederationConfig,
  info: DenseFederationInfo
): void {
  if (!config.features.chunksInImportMap) return;
  const taken = new Set([...info.shared.flatMap(s => Object.keys(s.entries)), ...config.externals]);
  const clash = allChunkImports(info).find(([specifier]) => taken.has(specifier));
  if (clash) {
    throw new Error(
      `The chunk '${clash[1]}' is imported as '${clash[0]}', which is also a shared, mapped or ` +
        'external name (features.chunksInImportMap). Set chunkNames.filePrefix so chunk names ' +
        'cannot match it.'
    );
  }
}

// Edges are imports between this build's own scripts: relative ones and the bare stems of
// `bareFiles`, its chunks under features.chunksInImportMap. Any other bare specifier is resolved
// by the import map, possibly to another build's file, so the walk stops there. A non-literal
// `import(x)` is no edge: bundlers split only on literal ones.
export function readImportGraph(
  io: FileReaderPort,
  outputDir: string,
  files: readonly OutputFile[],
  bareFiles: readonly string[] = []
): ImportGraph {
  const scripts = new Set(files.map(f => f.fileName).filter(isScript));
  const byBareName = new Map(bareFiles.map(fileName => [chunkSpecifier(fileName, true), fileName]));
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
  bare: boolean
): DenseFederationInfo {
  // An entry is no chunk: a dev entry named `foo.js` must not take the import of package `foo`.
  const roots = new Set([
    ...federationInfo.exposes.map(e => e.outFileName),
    ...federationInfo.shared.flatMap(s => Object.values(s.entries)),
  ]);
  const bareFiles = bare
    ? files.map(f => f.fileName).filter(file => isScript(file) && !roots.has(file))
    : [];
  const graph = readImportGraph(io, outputDir, files, bareFiles);
  const withChunks = <T extends object>(owner: T, roots: readonly string[]): T => {
    const chunks = ownerChunks(roots, graph, bare);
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
