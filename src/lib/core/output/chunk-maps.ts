import * as path from 'path';
import type { ImportSpecifier } from 'es-module-lexer/minimal';
import type { ChunkFiles, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { isChunkImport, toChunkImport } from '../../domain/core/chunk.js';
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

export function ownerChunks(roots: readonly string[], graph: ImportGraph): ChunkFiles | undefined {
  const staticClosure = closure(roots, f => graph(f).static);
  const all = closure(roots, f => {
    const g = graph(f);
    return [...g.static, ...g.dynamic];
  });

  const initial = [...staticClosure].sort();
  const lazy = [...all].filter(file => !staticClosure.has(file)).sort();
  if (initial.length === 0 && lazy.length === 0) return undefined;
  return {
    ...(initial.length > 0 && { initial }),
    ...(lazy.length > 0 && { lazy }),
  };
}

// Import name -> file. Each owner's files in one sorted run keep the import map's row order.
export function chunkImportsOf(info: DenseFederationInfo): Map<string, string> {
  const imports = new Map<string, string>();
  for (const { chunks } of [...info.exposes, ...info.shared]) {
    for (const file of [...(chunks?.initial ?? []), ...(chunks?.lazy ?? [])].sort()) {
      imports.set(toChunkImport(file, info.chunkImportPrefix), file);
    }
  }
  return imports;
}

// Edges are imports between this build's own scripts: relative ones and its chunks under the
// import prefix. Any other bare specifier is resolved by the import map, possibly to another
// build's file, so the walk stops there. A non-literal `import(x)` is no edge: bundlers split
// only on literal ones.
export function readImportGraph(
  io: FileReaderPort,
  outputDir: string,
  files: readonly OutputFile[],
  importPrefix: string
): ImportGraph {
  const scripts = new Set(files.map(f => f.fileName).filter(isScript));
  const byChunkImport = new Map(
    [...scripts].map(fileName => [toChunkImport(fileName, importPrefix), fileName])
  );
  const memo = new Map<string, FileImports>();
  const none: FileImports = { static: [], dynamic: [] };

  const resolve = (specifier: string): string | undefined => {
    if (isChunkImport(specifier, importPrefix)) return byChunkImport.get(specifier);
    if (!specifier.startsWith('./')) return undefined;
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
  federationInfo: DenseFederationInfo
): DenseFederationInfo {
  const graph = readImportGraph(io, outputDir, files, federationInfo.chunkImportPrefix);
  const withChunks = <T extends object>(owner: T, roots: readonly string[]): T => {
    const chunks = ownerChunks(roots, graph);
    return chunks ? { ...owner, chunks } : owner;
  };

  return {
    ...federationInfo,
    exposes: federationInfo.exposes.map(e => withChunks(e, [e.outFileName])),
    shared: federationInfo.shared.map(s => withChunks(s, Object.values(s.entries))),
  };
}

export function withChunkMaps(
  fedOptions: NormalizedFederationOptions,
  files: readonly OutputFile[],
  federationInfo: DenseFederationInfo
): DenseFederationInfo {
  return withChunkMapsCore(nodeIo, resolveOutputPath(fedOptions), files, federationInfo);
}
