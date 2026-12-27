import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type {
  ImportEdge,
  ModuleNavigator,
  ResolveScope,
} from '../../domain/core/providers.contract.js';
import { isBare } from '../../utils/bare-specifier.js';

export type WalkedImports = ReadonlyMap<string, readonly ImportEdge[]>;

export function walkImports(
  io: FileReaderPort,
  navigator: ModuleNavigator,
  roots: readonly string[],
  scope: ResolveScope,
  walked = new Map<string, readonly ImportEdge[]>()
): WalkedImports {
  // A missing root is skipped: the navigator answers it like a file without imports.
  const stack = roots.filter(root => io.isFile(root)).reverse();
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (walked.has(file)) continue;
    const edges = navigator.imports(file, scope).map(withoutEndSlash);
    walked.set(file, edges);
    for (let i = edges.length - 1; i >= 0; i--) {
      const { file: target, kind } = edges[i]!;
      if (target && kind === 'value' && !walked.has(target)) stack.push(target);
    }
  }
  return walked;
}

// `buffer/` asks for the npm package instead of Node's own module; see docs/architecture/externals.md.
const withoutEndSlash = (edge: ImportEdge): ImportEdge =>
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
