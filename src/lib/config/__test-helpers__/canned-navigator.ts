import * as path from 'path';
import type { ImportEdge, ModuleNavigator } from '../../domain/core/providers.contract.js';

export type EdgeTable = ReadonlyMap<string, readonly ImportEdge[]>;

// A navigator answering imports() from a table, the way the 4.x specs canned sheriff's output, and
// asking `base` for any other file.
export function cannedNavigator(base: ModuleNavigator, table: EdgeTable): ModuleNavigator {
  return { ...base, imports: (file, scope) => table.get(file) ?? base.imports(file, scope) };
}

// Reads only package files under node_modules, as the package scan always did; a workspace file the
// canned scan does not list has no imports.
export function packagesOnly(navigator: ModuleNavigator): ModuleNavigator {
  return {
    ...navigator,
    imports: (file, scope) =>
      file.split(path.sep).includes('node_modules') ? navigator.imports(file, scope) : [],
  };
}

// One file of sheriff's ProjectData, as the specs canned it: workspace-relative paths.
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
