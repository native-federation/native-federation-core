import type { EntryPoint, NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import { logger } from '../../utils/logger.js';

let _buildAdapter: NFBuildAdapter | null = null;

export function setBuildAdapter(buildAdapter: NFBuildAdapter): void {
  assertSharedCacheKey(buildAdapter);
  _buildAdapter = buildAdapter;
}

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

export function getBuildAdapter(): NFBuildAdapter {
  if (!_buildAdapter) {
    logger.error('Please set a BuildAdapter!');
    throw new Error('BuildAdapter not set');
  }
  return _buildAdapter;
}

// `name` is the package and `key` the specifier, for core's records and messages; adapters never
// see either.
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

// Copies of the adapter's fields only, since core later changes its own entries. Sorted, because
// a bundler orders a shared chunk's modules by entry order, so config key order would move chunk
// names; code-unit order, so the locale cannot.
export function adapterEntryPoints(entryPoints: readonly EntryPoint[]): EntryPoint[] {
  return entryPoints
    .map(({ fileName, outName }) => ({ fileName, outName }))
    .sort((a, b) => (a.outName < b.outName ? -1 : a.outName > b.outName ? 1 : 0));
}
