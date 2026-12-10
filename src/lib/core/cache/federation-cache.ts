import type { FederationCache } from '../../domain/core/federation-cache.contract.js';
import type { ArtifactInfo, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { SharedBundleResult } from '../build/bundle-shared.js';

export function createFederationCache(cachePath: string): FederationCache {
  return { cachePath };
}

export function addSharedToCache(
  cache: FederationCache,
  bundleName: string,
  { entries, integrity, outputFiles, adapterData }: SharedBundleResult
) {
  cache.sharedEntryFiles = { ...cache.sharedEntryFiles, ...entries };
  cache.sharedFiles = { ...cache.sharedFiles, [bundleName]: outputFiles };
  if (adapterData !== undefined) {
    cache.adapterData = { ...cache.adapterData, [bundleName]: adapterData };
  }
  if (integrity) {
    if (!cache.integrity) cache.integrity = {};
    cache.integrity = { ...cache.integrity, ...integrity };
  }
}

type SharedState = Pick<
  FederationCache,
  'sharedEntryFiles' | 'integrity' | 'sharedFiles' | 'adapterData'
>;

const pickShared = ({ sharedEntryFiles, integrity, sharedFiles, adapterData }: SharedState) => ({
  sharedEntryFiles,
  integrity,
  sharedFiles,
  adapterData,
});

const emptyShared = (): SharedState => ({
  sharedEntryFiles: undefined,
  integrity: undefined,
  sharedFiles: undefined,
  adapterData: undefined,
});

// The bundles add to a staged copy, written back in one assignment only once all of them ran, so a
// failed or aborted run leaves the last complete shared entry files in place. Until then the run is
// marked incomplete: one that cleared a bundle's disk cache and then failed must not be skipped
// next time.
export async function withStagedShared(
  cache: FederationCache,
  run: (staged: FederationCache) => Promise<void>
): Promise<void> {
  cache.sharedRunIncomplete = true;
  const staged: FederationCache = { ...cache, ...emptyShared() };
  await run(staged);
  Object.assign(cache, pickShared(staged));
  cache.sharedRunIncomplete = false;
}

// Replaced, never merged: a rebuild's chunks need not keep their names, and stale ones stay on disk.
export function recordArtifactFiles(cache: FederationCache, artifactInfo: ArtifactInfo): void {
  cache.artifactFiles = artifactInfo.outputFiles ?? [];
}

export function collectOutputFiles(cache: FederationCache): OutputFile[] {
  const byName = new Map<string, OutputFile>();
  for (const file of [
    ...Object.values(cache.sharedFiles ?? {}).flat(),
    ...(cache.artifactFiles ?? []),
  ]) {
    // Bundles write flat into one folder, so two that emit the same content-named chunk share one
    // file. 'browser' wins: the browser can load it, so a built-in it imports is a real break.
    if (byName.get(file.fileName)?.platform !== 'browser') byName.set(file.fileName, file);
  }
  return [...byName.values()];
}

export function collectInputs(cache: FederationCache): string[] {
  return [...new Set(Object.values(cache.bundleInputs ?? {}).flat())];
}
