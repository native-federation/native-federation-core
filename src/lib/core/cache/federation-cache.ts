import type { BuiltBundle, FederationCache } from '../../domain/core/federation-cache.contract.js';
import type { OutputFile } from '../../domain/core/federation-info.contract.js';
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

// Before the first build of a run: every bundle gets this run's files on top of those it has not
// built since, so a bundle the run skips or a failed run never reached still hears of them.
export function startBundleRun(
  cache: FederationCache,
  bundleNames: string[],
  modifiedFiles: string[] | undefined
): void {
  if (!modifiedFiles) {
    Object.assign(cache, { builtBundles: {}, pendingFiles: {}, unfinished: [], unselected: [] });
  } else cache.unselected = union(cache.unselected ?? [], modifiedFiles);
  for (const name of bundleNames) addPendingFiles(cache, name, modifiedFiles ?? []);
}

export function addPendingFiles(cache: FederationCache, name: string, files: string[]): void {
  cache.pendingFiles = {
    ...cache.pendingFiles,
    [name]: union(cache.pendingFiles?.[name] ?? [], files),
  };
}

export function markUnfinished(cache: FederationCache, names: Iterable<string>): void {
  cache.unfinished = union(cache.unfinished ?? [], [...names]);
}

export const decisionKey = (importer: string, imported: string): string =>
  `${importer}\0${imported}`;

export function parseDecisionKey(key: string): { importer: string; imported: string } {
  const [importer, imported] = key.split('\0') as [string, string];
  return { importer, imported };
}

// The build answers again for the importers it was told of; a bundler may skip the resolver for any
// other file, so their decisions are kept. See docs/architecture/file-watcher.md.
export function commitBuiltBundle(cache: FederationCache, name: string, built: BuiltBundle): void {
  const told = new Set(cache.pendingFiles?.[name]);
  const kept = Object.entries(cache.builtBundles?.[name]?.decisions ?? {}).filter(
    ([key]) => !told.has(parseDecisionKey(key).importer)
  );
  const decisions = { ...Object.fromEntries(kept), ...built.decisions };
  cache.builtBundles = { ...cache.builtBundles, [name]: { ...built, decisions } };
  const { [name]: _done, ...pending } = cache.pendingFiles ?? {};
  cache.pendingFiles = pending;
  cache.unfinished = cache.unfinished?.filter(bundle => bundle !== name);
}

// A rebuild's chunks need not keep their names: a bundle's record holds only its latest files, and
// stale ones stay on disk unlisted.
export function builtBundleFiles(cache: FederationCache): OutputFile[] {
  return uniqueByName(Object.values(cache.builtBundles ?? {}).flatMap(built => built.files));
}

export function collectOutputFiles(cache: FederationCache): OutputFile[] {
  return uniqueByName([
    ...Object.values(cache.sharedFiles ?? {}).flat(),
    ...builtBundleFiles(cache),
  ]);
}

// Bundles write flat into one folder, so two that emit the same content-named chunk share one file.
// 'browser' wins: the browser can load it, so a built-in it imports is a real break.
function uniqueByName(files: OutputFile[]): OutputFile[] {
  const byName = new Map<string, OutputFile>();
  for (const file of files) {
    if (byName.get(file.fileName)?.platform !== 'browser') byName.set(file.fileName, file);
  }
  return [...byName.values()];
}

export function collectInputs(cache: FederationCache): string[] {
  return [...new Set(Object.values(cache.builtBundles ?? {}).flatMap(built => built.inputs))];
}

function union(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}
