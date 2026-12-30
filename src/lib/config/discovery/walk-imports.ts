import * as path from 'path';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { ImportEdge, ModuleAnalyzer, Resolve } from '../../domain/core/analyzer.contract.js';
import { isCode } from '../match-mapping.js';
import { isBare } from '../../utils/bare-specifier.js';

/** `'asset'`: names a file the analyzer does not read, such as a stylesheet, which is not followed. */
export interface WalkedEdge extends Omit<ImportEdge, 'kind'> {
  kind: ImportEdge['kind'] | 'asset';
  file: string | null;
}

// A query (`?raw`) is the bundler's.
export const withoutQuery = (specifier: string): string => specifier.replace(/\?.*$/, '');

export type WalkedImports = ReadonlyMap<string, readonly WalkedEdge[]>;

export function walkImports(
  io: FileReaderPort,
  analyzer: Pick<ModuleAnalyzer, 'imports'>,
  roots: readonly string[],
  resolve: Resolve,
  walked = new Map<string, readonly WalkedEdge[]>()
): WalkedImports {
  // A missing root is skipped: the analyzer answers it like a file without imports.
  const stack = roots.filter(root => io.isFile(root)).reverse();
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (walked.has(file)) continue;
    const edges = analyzer.imports(file).map(edge => {
      const { specifier, kind } = edge;
      if (kind === 'type') return { ...edge, file: null };
      const target = resolve(specifier, file);
      const named = path.resolve(path.dirname(file), withoutQuery(specifier));
      // A compiler answers `button.css.ts` for `./button.css`, also beside a `button.css`.
      if (!isBare(specifier) && !isCode(named) && named !== target && io.isFile(named)) {
        return { ...edge, file: named, kind: 'asset' as const };
      }
      return withoutEndSlash({ ...edge, file: target });
    });
    walked.set(file, edges);
    for (let i = edges.length - 1; i >= 0; i--) {
      const { file: target, kind } = edges[i]!;
      if (target && kind === 'value' && !walked.has(target)) stack.push(target);
    }
  }
  return walked;
}

// `buffer/` asks for the npm package instead of Node's own module; see docs/architecture/externals.md.
const withoutEndSlash = (edge: WalkedEdge): WalkedEdge =>
  !edge.file && isBare(edge.specifier) && edge.specifier.endsWith('/')
    ? { ...edge, specifier: edge.specifier.slice(0, -1) }
    : edge;

export function packagesOf(walked: WalkedImports): string[] {
  const packages = new Set<string>();
  for (const edges of walked.values()) {
    for (const { specifier, file, kind } of edges) {
      if (!file && kind === 'value' && isBare(specifier)) packages.add(specifier);
    }
  }
  return [...packages];
}
