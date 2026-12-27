import type { BundleRecord, FederationCache } from '../../domain/core/federation-cache.contract.js';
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
  'sharedEntryFiles' | 'sharedVersions' | 'integrity' | 'sharedFiles' | 'adapterData'
>;

const pickShared = ({
  sharedEntryFiles,
  sharedVersions,
  integrity,
  sharedFiles,
  adapterData,
}: SharedState) => ({
  sharedEntryFiles,
  sharedVersions,
  integrity,
  sharedFiles,
  adapterData,
});

const emptyShared = (): SharedState => ({
  sharedEntryFiles: undefined,
  sharedVersions: undefined,
  integrity: undefined,
  sharedFiles: undefined,
  adapterData: undefined,
});

// A failed run leaves the last complete results in place, but must not be skipped next time: it may
// have cleared a bundle's disk cache.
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

// Call before a run's first build: a bundle it skips or never reaches still hears of the files.
export function startBundleRun(
  cache: FederationCache,
  bundleNames: string[],
  modifiedFiles: string[] | undefined,
  canonicalFile: (file: string) => string
): void {
  if (!modifiedFiles) {
    // Its inputs and files hold until a bundle is rebuilt: fb.inputs and fb.outputFiles read them.
    for (const built of Object.values(cache.builtBundles ?? {})) built.decisions = {};
    Object.assign(cache, {
      pendingFiles: {},
      flippedOnly: {},
      unfinished: [],
      knownFiles: undefined,
    });
  }
  const reported = new Set(modifiedFiles?.map(canonicalFile));
  for (const name of bundleNames) {
    addPendingFiles(cache, name, modifiedFiles ?? []);
    const { [name]: flipped = [], ...others } = cache.flippedOnly ?? {};
    const left = flipped.filter(file => !reported.has(file));
    cache.flippedOnly = left.length ? { ...others, [name]: left } : others;
  }
}

// An importer no run reported stays apart in flippedOnly: it was not edited.
export function addFlippedFiles(
  cache: FederationCache,
  name: string,
  importers: string[],
  canonicalFile: (file: string) => string
): void {
  const pending = new Set(cache.pendingFiles?.[name]?.map(canonicalFile));
  cache.flippedOnly = {
    ...cache.flippedOnly,
    [name]: union(
      cache.flippedOnly?.[name] ?? [],
      importers.map(canonicalFile).filter(file => !pending.has(file))
    ),
  };
  addPendingFiles(cache, name, importers);
}

function addPendingFiles(cache: FederationCache, name: string, files: string[]): void {
  cache.pendingFiles = {
    ...cache.pendingFiles,
    [name]: union(cache.pendingFiles?.[name] ?? [], files),
  };
}

export function markUnfinished(cache: FederationCache, names: Iterable<string>): void {
  cache.unfinished = union(cache.unfinished ?? [], [...names]);
}

// `told` is the build's modifiedFiles. A bundler may skip the resolver for a file it did not
// rebuild, so an unedited importer it asked nothing about keeps its decisions. See
// docs/architecture/file-watcher.md.
export function commitBuiltBundle(
  cache: FederationCache,
  name: string,
  built: BundleRecord,
  canonicalFile: (file: string) => string,
  told: readonly string[] = []
): void {
  const { [name]: asked = {}, ...staged } = cache.stagedDecisions ?? {};
  const reads = new Set(built.canonicalInputs);
  const flipped = new Set(cache.flippedOnly?.[name]);
  const edited = new Set(told.map(canonicalFile).filter(file => !flipped.has(file)));
  const askedAbout = new Set(Object.keys(asked).map(canonicalFile));
  const previous = cache.builtBundles?.[name]?.decisions ?? {};
  const kept = Object.entries(previous).filter(([importer]) => {
    const file = canonicalFile(importer);
    return !askedAbout.has(file) && !edited.has(file) && reads.has(file);
  });
  const answered = Object.entries(asked).filter(([, answers]) => Object.keys(answers).length > 0);
  const decisions = Object.fromEntries([...kept, ...answered]);
  const left = Object.keys(previous).filter(importer => !reads.has(canonicalFile(importer)));
  cache.builtBundles = { ...cache.builtBundles, [name]: { ...built, decisions, left } };
  cache.stagedDecisions = staged;
  const { [name]: _done, ...pending } = cache.pendingFiles ?? {};
  cache.pendingFiles = pending;
  const { [name]: _flipped, ...flippedOnly } = cache.flippedOnly ?? {};
  cache.flippedOnly = flippedOnly;
  cache.unfinished = cache.unfinished?.filter(bundle => bundle !== name);
}

// Only the latest files: a rebuild can rename its chunks, and stale ones stay on disk unlisted.
export function builtBundleFiles(cache: FederationCache): OutputFile[] {
  return uniqueByName(Object.values(cache.builtBundles ?? {}).flatMap(built => built.files));
}

export function filesByBundle(cache: FederationCache): Record<string, OutputFile[]> {
  const built = Object.entries(cache.builtBundles ?? {}).map(([name, { files }]) => [name, files]);
  return { ...cache.sharedFiles, ...Object.fromEntries(built) };
}

export function collectOutputFiles(cache: FederationCache): OutputFile[] {
  return uniqueByName(Object.values(filesByBundle(cache)).flat());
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
