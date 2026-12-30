import * as path from 'path';
import type { ModuleAnalyzer } from '../../domain/core/analyzer.contract.js';
import type { WalkedEdge } from '../discovery/walk-imports.js';

export type EdgeTable = ReadonlyMap<string, readonly WalkedEdge[]>;

// An analyzer answering from a table, resolving included, and asking `base` for any other file.
export function cannedAnalyzer<T extends ModuleAnalyzer>(base: T, table: EdgeTable): T {
  return {
    ...base,
    imports: file =>
      table.get(file)?.map(({ specifier, kind }) => ({ specifier, kind })) ?? base.imports(file),
    resolver: aliases => {
      const resolve = base.resolver(aliases);
      return (specifier, fromFile) => {
        const edge = table.get(fromFile)?.find(edge => edge.specifier === specifier);
        return edge ? edge.file : resolve(specifier, fromFile);
      };
    },
  };
}

// Reads only package files under node_modules; a workspace file the canned scan does not list has
// no imports.
export function packagesOnly<T extends ModuleAnalyzer>(analyzer: T): T {
  return {
    ...analyzer,
    imports: file => (file.split(path.sep).includes('node_modules') ? analyzer.imports(file) : []),
  };
}

// One file of a canned scan, in the format of sheriff's ProjectData: workspace-relative paths.
export interface SheriffFile {
  imports?: string[];
  externalLibraries?: string[];
  unresolvedImports?: string[];
  rawImports?: Record<string, string[]>;
}

export function sheriffTable(root: string, data: Record<string, SheriffFile>): EdgeTable {
  return new Map(
    Object.entries(data).map(([name, info]) => {
      const resolved = [...new Set(info.imports ?? [])].flatMap(imp => {
        const file = path.join(root, imp);
        // Only canned specs list an import without its specifiers; the resolved path stands in,
        // so it never equals a mapping name.
        const raw = info.rawImports?.[imp];
        return (raw?.length ? raw : [file]).map(specifier => edge(specifier, file));
      });
      const bare = [...(info.externalLibraries ?? []), ...(info.unresolvedImports ?? [])];
      return [
        path.resolve(root, name),
        [...resolved, ...bare.map(specifier => edge(specifier, null))],
      ];
    })
  );
}

const edge = (specifier: string, file: string | null): WalkedEdge => ({
  specifier,
  file,
  kind: 'value',
});
