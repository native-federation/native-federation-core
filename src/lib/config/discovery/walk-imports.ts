import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type {
  ImportEdge,
  ModuleNavigator,
  ResolveScope,
} from '../../domain/core/providers.contract.js';
import { isBare } from '../../utils/bare-specifier.js';

// File -> its edges, in the order the walk first reached it.
export type WalkedImports = ReadonlyMap<string, readonly ImportEdge[]>;

// Depth first, preorder: roots in order, edges in source order, one `seen` across roots. Only value
// edges with a file are followed: the compile drops a type edge, so nothing behind it runs. A root
// that does not exist is skipped, since the navigator answers an unreadable file and an import-free
// one alike. Given `walked`, it extends that walk and reads only files it does not hold yet.
export function walkImports(
  io: FileReaderPort,
  navigator: ModuleNavigator,
  roots: readonly string[],
  scope: ResolveScope,
  walked = new Map<string, readonly ImportEdge[]>()
): WalkedImports {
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
