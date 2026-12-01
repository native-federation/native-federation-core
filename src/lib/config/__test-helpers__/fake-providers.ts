// A table-backed stand-in for the providers: `resolve` over a fixture's file list and an analysis
// session answering from one fixture of discovery-goldens/analysis.json. It holds exports and
// resolve only; no edges table yet, since nothing reads one.
//
// `reaches` is not a provider member, but the resolver policy still asks it, so the fake answers it
// from the golden too.
import * as path from 'path';
import type { AnalysisSession, BindingId, Resolve } from '../../domain/core/providers.contract.js';
import type { MappingResolverBacking } from '../mapping-imports.js';

type GoldenSurface = Record<string, BindingId> | null;

// One fixture of analysis.json: posix paths relative to the fixture root.
export interface AnalysisGolden {
  exports: Record<string, { complete: GoldenSurface; partial: GoldenSurface; reaches: boolean }>;
}

// What bundler resolution tries for an extensionless or directory specifier, in its order.
const CANDIDATES = ['', '.ts', '.tsx', '.d.ts', '.js', '/index.ts', '/index.tsx', '/index.js'];

function createFakeResolve(root: string, files: readonly string[]): Resolve {
  const known = new Set(files.map(file => path.join(root, file)));
  return (specifier, fromFile) => {
    if (!specifier.startsWith('.')) return null;
    const target = path.resolve(path.dirname(fromFile), specifier);
    return CANDIDATES.map(suffix => target + suffix).find(file => known.has(file)) ?? null;
  };
}

function createFakeSession(
  root: string,
  golden: AnalysisGolden
): AnalysisSession & { reaches(file: string): boolean } {
  const row = (file: string) => golden.exports[path.relative(root, file).split(path.sep).join('/')];
  const surface = (answer: GoldenSurface | undefined) =>
    answer ? new Map(Object.entries(answer)) : null;
  return {
    exports: (file, { complete }) => surface(complete ? row(file)?.complete : row(file)?.partial),
    reaches: file => row(file)?.reaches ?? false,
  };
}

export function createFakeBacking(
  root: string,
  files: readonly string[],
  golden: AnalysisGolden
): MappingResolverBacking {
  return {
    resolve: createFakeResolve(root, files),
    session: () => createFakeSession(root, golden),
  };
}
