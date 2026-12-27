import type { EntryPoint, NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import { resolveModuleFile } from '../../utils/module-file.js';

// A JS adapter bypasses the types; without the key it would build against a contract it predates.
export function assertSharedCacheKey(buildAdapter: NFBuildAdapter): void {
  if (buildAdapter.sharedCacheKey && typeof buildAdapter.sharedCacheKey === 'object') return;
  throw new Error(
    'externalsCacheKey' in buildAdapter
      ? 'The build adapter implements externalsCacheKey, which was renamed to sharedCacheKey: ' +
          'update the adapter to a version built for this core.'
      : 'The build adapter must implement sharedCacheKey.'
  );
}

// `name` is the package and `key` the specifier.
export type KeyedEntryPoint = EntryPoint & { name: string; key: string };

// Read once the adapter's rename and the rename by content are done. Each package's object is
// built whole, so a package named like an Object.prototype member gets an own key.
export function packageFiles(entryPoints: readonly KeyedEntryPoint[]): PackageFiles {
  const byPackage = new Map<string, Array<[string, string]>>();
  for (const { name, key, outName } of entryPoints) {
    byPackage.set(name, [...(byPackage.get(name) ?? []), [key, outName]]);
  }
  return Object.fromEntries(
    [...byPackage].map(([name, files]) => [name, Object.fromEntries(files)])
  );
}

// Copies, since core later changes its own entries. In code-unit order, because entry order moves
// chunk names (docs/architecture/chunks.md). A file that is not there keeps its path, so the
// bundler reports it or a plugin supplies it.
export function adapterEntryPoints(
  io: FileReaderPort,
  entryPoints: readonly EntryPoint[]
): EntryPoint[] {
  return entryPoints
    .map(({ fileName, outName }) => ({
      fileName: resolveModuleFile(io, fileName) ?? fileName,
      outName,
    }))
    .sort((a, b) => (a.outName < b.outName ? -1 : a.outName > b.outName ? 1 : 0));
}
