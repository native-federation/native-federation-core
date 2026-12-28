import * as path from 'path';
import type { ImportEdge, ModuleAnalyzer } from '../../domain/core/analyzer.contract.js';

export type EdgeTable = ReadonlyMap<string, readonly ImportEdge[]>;

// An analyzer answering imports() from a table, and asking `base` for any other file.
export function cannedAnalyzer<T extends ModuleAnalyzer>(base: T, table: EdgeTable): T {
  return { ...base, imports: (file, scope) => table.get(file) ?? base.imports(file, scope) };
}

// Reads only package files under node_modules; a workspace file the canned scan does not list has
// no imports.
export function packagesOnly<T extends ModuleAnalyzer>(analyzer: T): T {
  return {
    ...analyzer,
    imports: (file, scope) =>
      file.split(path.sep).includes('node_modules') ? analyzer.imports(file, scope) : [],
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

const edge = (specifier: string, file: string | null): ImportEdge => ({
  specifier,
  file,
  kind: 'value',
});
