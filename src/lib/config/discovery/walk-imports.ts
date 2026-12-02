import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type {
  ImportEdge,
  ModuleNavigator,
  ResolveScope,
} from '../../domain/core/providers.contract.js';
import { isBare } from '../../utils/bare-specifier.js';

// File -> its edges, in the order the walk first reached it.
export type WalkedImports = ReadonlyMap<string, readonly ImportEdge[]>;

// Depth first, preorder: roots in order, edges in source order, one `seen` across roots. Value and
// type edges with a file are followed, asset edges never. A root that does not exist is skipped,
// since the navigator answers an unreadable file and an import-free one alike.
export function walkImports(
  io: FileReaderPort,
  navigator: ModuleNavigator,
  roots: readonly string[],
  scope: ResolveScope
): WalkedImports {
  const walked = new Map<string, readonly ImportEdge[]>();
  const stack = roots.filter(root => io.isFile(root)).reverse();
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (walked.has(file)) continue;
    const edges = navigator.imports(file, scope);
    walked.set(file, edges);
    for (let i = edges.length - 1; i >= 0; i--) {
      const { file: target, kind } = edges[i]!;
      if (target && kind !== 'asset' && !walked.has(target)) stack.push(target);
    }
  }
  return walked;
}

// Type edges count like value edges until sharing/02; an asset edge never names a package.
export function packagesOf(walked: WalkedImports): string[] {
  const packages = new Set<string>();
  for (const edges of walked.values()) {
    for (const { specifier, file, kind } of edges) {
      if (!file && kind !== 'asset' && isBare(specifier)) packages.add(specifier);
    }
  }
  return [...packages];
}
