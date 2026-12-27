import * as path from 'path';
import type {
  BundleChunks,
  FederationInfo,
  FileImports,
  OutputFile,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { EXPOSED_BUNDLE, mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';

type BundleFiles = Readonly<Record<string, readonly OutputFile[]>>;

const chunksOf = (files: readonly OutputFile[]): string[] =>
  files
    .filter(file => file.chunk)
    .map(file => file.fileName)
    .sort();

// The bare name the built code imports each chunk by with `chunkFiles.relative: false`.
export const chunkImportsOf = (files: readonly OutputFile[]): Record<string, string> =>
  Object.fromEntries(chunksOf(files).map(file => [chunkStem(file), file]));

const entryFiles = (packages: readonly SharedInfo[]) =>
  packages.flatMap(({ entries }) => Object.values(entries));

// `imports` is what each built script imports, by file name.
export function chunksByBundle(
  config: Pick<NormalizedFederationConfig, 'shared' | 'sharedMappings' | 'platform'>,
  bundles: BundleFiles,
  { shared, exposes, integrity, chunkImports = {} }: FederationInfo,
  imports: Readonly<Record<string, FileImports>>
): Record<string, BundleChunks> {
  const files = Object.values(bundles).flat();
  const chunkFiles = new Set(chunksOf(files));
  // Any other bare specifier is the import map's, possibly another build's file.
  const resolve = (specifier: string): string[] => {
    if (Object.hasOwn(chunkImports, specifier)) return [chunkImports[specifier]!];
    return specifier.startsWith('./') ? [path.posix.normalize(specifier)] : [];
  };
  const eagerOf = (entries: readonly string[]): string[] => {
    const reached = new Set(entries);
    // A Set yields what is added while it is iterated.
    for (const file of reached) {
      imports[file]?.static?.flatMap(resolve).forEach(dep => reached.add(dep));
    }
    return [...reached].filter(file => chunkFiles.has(file)).sort();
  };

  // Not by file name: two bundles can write the same entry file.
  const bundleOf = ({ packageName: name }: SharedInfo): string =>
    Object.hasOwn(config.sharedMappings, name)
      ? mappingBundleOf(name, config.sharedMappings[name])
      : sharedBundleOf(name, config.shared[name]!, config.platform);
  const packagesOf = new Map<string, SharedInfo[]>();
  for (const record of shared) {
    const bundle = bundleOf(record);
    packagesOf.set(bundle, [...(packagesOf.get(bundle) ?? []), record]);
  }
  const writers = new Map<string, number>();
  for (const { fileName } of files) writers.set(fileName, (writers.get(fileName) ?? 0) + 1);

  const chunks: Record<string, BundleChunks> = {};
  for (const [bundle, packages] of packagesOf) {
    const eager = eagerOf(entryFiles(packages.filter(({ preload }) => preload)));
    const listed = new Set([...entryFiles(packages), ...eager]);
    const other = bundles[bundle]!.map(({ fileName }) => fileName)
      .filter(file => integrity?.[file] && writers.get(file) === 1 && !listed.has(file))
      .sort();
    // Without a row, a package counts as built alone.
    const isHashedPool = integrity && packages.length > 1;
    if (!isHashedPool && eager.length + other.length === 0) continue;
    chunks[bundle] = {
      packages: packages.map(({ packageName }) => packageName),
      ...(eager.length > 0 && { eager }),
      ...(other.length > 0 && { other }),
    };
  }
  const lists = exposes
    .map(({ key, outFileName }) => [key, eagerOf([outFileName])] as const)
    .filter(([, eager]) => eager.length > 0);
  if (lists.length > 0) chunks[EXPOSED_BUNDLE] = { exposes: Object.fromEntries(lists) };
  return chunks;
}

export function assertNoChunkNameCollision(
  config: NormalizedFederationConfig,
  info: FederationInfo
): void {
  if (!info.chunkImports) return;
  const taken = new Set([...info.shared.flatMap(s => Object.keys(s.entries)), ...config.externals]);
  const clash = Object.entries(info.chunkImports).find(([specifier]) => taken.has(specifier));
  if (clash) {
    throw new Error(
      `The chunk '${clash[1]}' is imported as '${clash[0]}', which is also a shared, mapped or ` +
        'external name (chunkFiles.relative: false). Set chunkFiles.prefix so chunk names ' +
        'cannot match it.'
    );
  }
}
