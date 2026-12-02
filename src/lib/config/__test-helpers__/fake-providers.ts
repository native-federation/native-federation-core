// Table-backed stand-ins for the providers: a navigator whose `resolve` works over a fixture's file
// list and whose `imports` answers from one fixture of discovery-goldens/analysis.json, and an
// analysis session answering exports from the same fixture.
import * as path from 'path';
import type {
  BindingId,
  ImportEdge,
  ModuleAnalysis,
  ModuleNavigator,
} from '../../domain/core/providers.contract.js';

type GoldenSurface = Record<string, BindingId> | null;

// One fixture of analysis.json: posix paths relative to the fixture root.
export interface AnalysisGolden {
  exports: Record<
    string,
    { complete: GoldenSurface; partial: GoldenSurface; imports: ImportEdge[]; reaches: boolean }
  >;
}

// What bundler resolution tries for an extensionless or directory specifier, in its order.
const CANDIDATES = ['', '.ts', '.tsx', '.d.ts', '.js', '/index.ts', '/index.tsx', '/index.js'];

export function createFakeProviders(
  root: string,
  files: readonly string[],
  golden: AnalysisGolden
): { navigator: ModuleNavigator; analysis: ModuleAnalysis } {
  const known = new Set(files.map(file => path.join(root, file)));
  const row = (file: string) => golden.exports[path.relative(root, file).split(path.sep).join('/')];
  const surface = (answer: GoldenSurface | undefined) =>
    answer ? new Map(Object.entries(answer)) : null;

  return {
    navigator: {
      aliases: () => ({}),
      resolve: (specifier, fromFile) => {
        if (!specifier.startsWith('.')) return null;
        const target = path.resolve(path.dirname(fromFile), specifier);
        return CANDIDATES.map(suffix => target + suffix).find(file => known.has(file)) ?? null;
      },
      imports: file =>
        (row(file)?.imports ?? []).map(e => ({ ...e, file: e.file && path.join(root, e.file) })),
    },
    analysis: {
      session: () => ({
        exports: (file, { complete }) =>
          surface(complete ? row(file)?.complete : row(file)?.partial),
      }),
    },
  };
}
