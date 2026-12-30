import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { ImportEdge, ModuleAnalyzer, Resolve } from '../../domain/core/analyzer.contract.js';
import { isModuleFile } from '../match-mapping.js';
import { isBare } from '../../utils/bare-specifier.js';

/** `'asset'`: a stylesheet, JSON or other data file, which is not followed. */
export interface WalkedEdge {
  specifier: string;
  kind: ImportEdge['kind'] | 'asset';
  file: string | null;
}

const ASSET =
  /\.(css|scss|sass|less|styl|json|html|txt|md|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|wasm|mp3|mp4|webm|wav)$/i;

// A query (`?raw`) is the bundler's.
const namesAsset = (specifier: string) => ASSET.test(specifier.replace(/\?.*$/, ''));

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
    const edges = analyzer.imports(file).map(({ specifier, kind }) => {
      const target = kind === 'type' ? null : resolve(specifier, file);
      // `./button.css` may name `button.css.ts`; a bundler takes that only without a `button.css`.
      const isScript = target && isModuleFile(target) && !io.isFile(target.replace(/\.[^.]+$/, ''));
      const isAsset = kind === 'value' && !isScript && namesAsset(specifier);
      return withoutEndSlash({ specifier, file: target, kind: isAsset ? 'asset' : kind });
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
