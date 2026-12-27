import path from 'path';
import { isDeepStrictEqual } from 'util';

import type { ArtifactInfo, IntegrityMap } from '../../domain/core/federation-info.contract.js';
import type { FileReaderPort, IoPort } from '../../domain/utils/io-port.contract.js';
import type {
  BundleRecord,
  FederationCache,
  ResettableMappingResolver,
} from '../../domain/core/federation-cache.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { readBundleOutputs, type BundleOutputs } from './read-bundle-outputs.js';
import { computeIntegrityMapCore } from './compute-integrity.js';
import { resolveOutputPath } from '../../utils/output-path.js';
import { logger } from '../../utils/logger.js';
import { normalize } from '../../utils/normalize.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { type BuildContext } from '../../domain/core/federation-options.contract.js';
import { AbortedError } from '../../utils/errors.js';
import type {
  EntryPoint,
  MappingImportResolver,
  NFBundleKind,
  NFBundleResult,
} from '../../domain/core/build-adapter.contract.js';
import { SCRIPT_EXTENSION, type ChunkFilesConfig } from '../../domain/core/chunk.js';
import { renameByContentCore } from './rename-by-content.js';
import { adapterEntryPoints, packageFiles, type KeyedEntryPoint } from './build-adapter.js';
import {
  EXPOSED_BUNDLE,
  islandNames,
  planMappingBundles,
  type MappingBundlePlan,
} from './mapping-bundle-plan.js';
import { rereadMappingVersions } from '../../config/mapping-version.js';
import { mappingImportResolverFor } from '../../config/mapping-imports.js';
import { assertWrittenToOutdir, toOutputFiles } from '../output/output-files.js';
import {
  addFlippedFiles,
  builtBundleFiles,
  collectInputs,
  collectOutputFiles,
  commitBuiltBundle,
  markUnfinished,
  startBundleRun,
} from '../cache/federation-cache.js';
import {
  canonicalPaths,
  selectIslands,
  selectionPaths,
  type CanonicalPaths,
  type SelectionPaths,
} from './select-islands.js';
import { isUnderDir } from '../../utils/path-patterns.js';

// Shared mappings and exposed modules build separately so the bundler cannot factor one chunk out
// of both: the exposed module would keep this build's copy while the import map may serve the
// mapping from another remote, with a copy of its own.

// What a run's start hands its bundling: the plans, one realpath cache for the run, and its time.
export interface ExposedAndMappingRun {
  plans: MappingBundlePlan[];
  paths: CanonicalPaths;
  startedAt: number;
}

// Once per run, before anything can throw, so a run that fails or aborts still hands its files on.
export function startExposedAndMappingRun(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  modifiedFiles: string[] | undefined,
  io: FileReaderPort = nodeIo
): ExposedAndMappingRun {
  const plans = planMappingBundles(config);
  const paths = canonicalPaths(io);
  const cache = fedOptions.federationCache;
  startBundleRun(
    cache,
    islandNames(plans),
    modifiedFiles && withoutOwnFiles(paths, fedOptions, modifiedFiles),
    paths.canonicalFile
  );
  cache.renamedAwayBefore = cache.renamedAway ?? [];
  cache.renamedAway = [];
  const known = (cache.knownFiles ??= new Map());
  // Checked on disk, as a delete may be reported by its folder, or not yet. With a realpath cache of
  // its own: a link missing now may be back before a bundle reads through it.
  const { canonicalFile } = canonicalPaths(io);
  for (const file of collectInputs(cache)) {
    if (!io.exists(file)) known.set(canonicalFile(file), false);
  }
  return { plans, paths, startedAt: Date.now() };
}

// A watcher over the workspace reports core's own writes back; they are never a source. Exactly
// those files, not the outdir: a source may live under it.
function withoutOwnFiles(
  { canonicalFile, canonicalDir }: CanonicalPaths,
  fedOptions: BuildContext,
  files: string[]
): string[] {
  const { federationCache: cache } = fedOptions;
  const outdir = resolveOutputPath(fedOptions);
  const own = new Set(
    [
      ...collectOutputFiles(cache).map(file => file.fileName),
      ...(cache.renamedAway ?? []),
      ...(cache.renamedAwayBefore ?? []),
      'remoteEntry.json',
      'importmap.json',
    ].map(name => canonicalFile(path.resolve(outdir, name)))
  );
  const cacheDir = canonicalDir(cache.cachePath);
  return files.filter(file => {
    const canonical = canonicalFile(file);
    return !own.has(canonical) && !isUnderDir(canonical, cacheDir);
  });
}

export async function bundleExposedAndMappings(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  bareImports: string[],
  modifiedFiles?: string[],
  signal?: AbortSignal
): Promise<ArtifactInfo> {
  return bundleExposedAndMappingsCore(
    { io: nodeIo },
    config,
    fedOptions,
    bareImports,
    modifiedFiles,
    signal
  );
}

type Deps = { io?: IoPort; isNew?: SelectionPaths['isNew'] };

export async function bundleExposedAndMappingsCore(
  deps: Deps,
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  bareImports: string[],
  modifiedFiles?: string[],
  signal?: AbortSignal
): Promise<ArtifactInfo> {
  const run = startExposedAndMappingRun(config, fedOptions, modifiedFiles, deps.io);
  return runExposedAndMappings(deps, config, fedOptions, run, bareImports, modifiedFiles, signal);
}

// After startExposedAndMappingRun, with what it returned.
export async function runExposedAndMappings(
  deps: Deps,
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  { plans, paths: canonical, startedAt }: ExposedAndMappingRun,
  bareImports: string[],
  modifiedFiles?: string[],
  signal?: AbortSignal
): Promise<ArtifactInfo> {
  if (signal?.aborted) {
    throw new AbortedError('[bundle-exposed-and-mappings] Aborted before bundling');
  }
  const io = deps.io ?? nodeIo;
  rereadMappingVersions(io, config.sharedMappings, fedOptions.workspaceRoot);
  // Exposed modules first, so a collision suffixes the mapping.
  const outNames = flatOutNames([
    ...Object.keys(config.exposes).map(key => path.posix.basename(key)),
    ...plans.flatMap(plan =>
      Object.values(plan.packages).flatMap(pkg =>
        Object.keys(pkg.entryPoints).map(specifier => specifier.replace(/[^A-Za-z0-9]/g, '_'))
      )
    ),
  ]).values();
  const exposes: Array<EntryPoint & { key: string; element?: string }> = Object.entries(
    config.exposes
  ).map(([key, expose]) => {
    // Absolute because adapters resolve a relative entry against cwd, not workspaceRoot.
    const fileName = path.resolve(fedOptions.workspaceRoot, expose.file);
    return { fileName, outName: outNames.next().value!, key, element: expose.element };
  });
  const mappingPlans = plans.map(plan => ({
    bundleName: plan.bundleName,
    chunks: plan.chunks,
    entryPoints: Object.entries(plan.packages).flatMap(([name, pkg]) =>
      Object.entries(pkg.entryPoints).map(([key, fileName]): KeyedEntryPoint => ({
        fileName,
        outName: outNames.next().value!,
        name,
        key,
      }))
    ),
  }));

  // A rebuild calls build without setup, so a context keeps the resolver it was set up with; each
  // run starts its session anew. See docs/architecture/mapping-imports.md.
  const cache = fedOptions.federationCache;
  cache.mappingResolver ??= mappingImportResolverFor(config.sharedMappings, io, cache);
  const resolver = cache.mappingResolver;
  resolver?.reset();

  const outdir = resolveOutputPath(fedOptions);
  const islands = islandNames(plans);
  const paths = selectionPaths(
    io,
    canonical,
    [...mappingPlans, { bundleName: EXPOSED_BUNDLE, entryPoints: exposes }],
    deps.isNew
  );
  const { selection, tableKey, flipped } = selectIslands(
    cache,
    resolver,
    islands,
    modifiedFiles,
    paths
  );
  for (const [island, importers] of flipped)
    addFlippedFiles(cache, island, importers, paths.canonicalFile);
  const isSelected = (bundle: string) => selection === 'all' || selection.has(bundle);
  const selected = islands.filter(isSelected);
  markUnfinished(cache, selected);
  // Here, not after the run: an island a failed run built answered from this table.
  cache.mappingTableKey = tableKey;
  const known = cache.knownFiles!;
  for (const file of modifiedFiles ?? []) known.set(paths.canonicalFile(file), paths.exists(file));
  // Reaches back to the last run that completed: an event may lag a run, and a run may stop before
  // it reads the file. By ctime, as a copy or a move can keep its mtime.
  const since = (modifiedFiles && cache.runStartedAt) || startedAt;
  const isOld = (file: string) => {
    const stat = io.stat(file);
    return !!stat && (stat.ctimeMs ?? stat.mtimeMs) < since;
  };

  // Returns each entry's final file name, renamed before the next bundle builds, so the two never
  // hold the bundler's names at once.
  const buildBundle = async (
    bundleName: string,
    entryPoints: EntryPoint[],
    chunks: boolean,
    kind: NFBundleKind,
    own: readonly string[] = []
  ): Promise<{ entries: Map<string, string>; record: BundleRecord; told?: string[] }> => {
    if (entryPoints.length === 0) {
      return { entries: new Map(), record: { inputs: [], canonicalInputs: [], files: [] } };
    }
    // A bundler may still hold answers core has no record of: those a build that failed asked for,
    // and those to importers that left the bundle.
    const { decisions = {}, left = [] } = cache.builtBundles?.[bundleName] ?? {};
    const unsaved = Object.entries(cache.stagedDecisions?.[bundleName] ?? {})
      .filter(([importer, answers]) => !isDeepStrictEqual(answers, decisions[importer] ?? {}))
      .map(([importer]) => importer);
    const forgotten = [...unsaved, ...left];
    addFlippedFiles(cache, bundleName, forgotten, paths.canonicalFile);
    const told = modifiedFiles && cache.pendingFiles?.[bundleName];

    let result: NFBundleResult;
    let outputs: BundleOutputs;
    try {
      cache.stagedDecisions = { ...cache.stagedDecisions, [bundleName]: {} };
      const resolved = adapterEntryPoints(io, entryPoints);
      const entryFiles = resolved.map(ep => ep.fileName).join('\n');
      // A context keeps its entry files, so an entry that moved (a.ts to a/index.ts) needs a new one.
      if (!modifiedFiles || cache.entryFiles?.[bundleName] !== entryFiles) {
        cache.entryFiles = { ...cache.entryFiles, [bundleName]: undefined };
        await fedOptions.adapter.setup(bundleName, {
          kind,
          entryPoints: resolved,
          bareImports,
          resolveMappingImport: resolver && recordingResolver(cache, resolver, bundleName, own),
          outdir,
          chunks,
        });
        cache.entryFiles = { ...cache.entryFiles, [bundleName]: entryFiles };
      }

      result = await fedOptions.adapter.build(bundleName, { signal, modifiedFiles: told });

      if (signal?.aborted) {
        throw new AbortedError('[bundle-exposed-and-mappings] Aborted after bundle');
      }
      outputs = readBundleOutputs(
        result,
        entryPoints.map(ep => ep.outName)
      );
    } catch (error) {
      if (!(error instanceof AbortedError)) {
        logger.error('Error building federation artifacts');
      }
      throw error;
    }

    const { files, builtAs, entries, removed } = finalizeBundleOutputs(io, outputs, {
      hashEntries: !fedOptions.dev,
      outdir,
      chunkFiles: config.chunkFiles,
    });
    cache.renamedAway = [...(cache.renamedAway ?? []), ...removed];
    if (fedOptions.dev && result.inputs.length === 0) warnNoInputs(cache, bundleName);
    const inputs = withNearestPackageJsons(io, result.inputs, fedOptions.workspaceRoot);
    const canonicalInputs = inputs.map(paths.canonicalFile);
    canonicalInputs.forEach((file, i) => {
      if (!known.has(file)) known.set(file, isOld(inputs[i]!));
    });
    return {
      entries,
      told,
      record: {
        inputs,
        canonicalInputs: canonicalInputs.sort(),
        files: toOutputFiles(files, 'browser', Object.keys(builtAs)),
        builtAs,
      },
    };
  };

  for (const plan of mappingPlans.filter(plan => isSelected(plan.bundleName))) {
    const { entryPoints } = plan;
    const isOneCopy = plan.chunks || entryPoints.length === 1;
    const isOnePackage = new Set(entryPoints.map(ep => ep.name)).size === 1;
    logger.info(`Bundling shared mappings with bundle type '${plan.bundleName}'`);
    const start = process.hrtime();
    const { entries, record, told } = await buildBundle(
      plan.bundleName,
      entryPoints,
      plan.chunks,
      'mapping',
      isOneCopy && isOnePackage ? entryPoints.map(ep => ep.key) : []
    );
    commitBuiltBundle(cache, plan.bundleName, record, paths.canonicalFile, told);
    const built = entryPoints.map(ep => ({ ...ep, outName: entries.get(ep.outName)! }));
    cache.mappingEntryFiles = { ...cache.mappingEntryFiles, ...packageFiles(built) };

    logger.measure(start, `Bundling '${plan.bundleName}' shared mappings`);
  }

  let exposedResult = cache.builtBundles?.[EXPOSED_BUNDLE]?.exposes ?? [];
  if (isSelected(EXPOSED_BUNDLE)) {
    if (exposes.length > 0) logger.info('Bundling exposed modules');
    const exposedStart = process.hrtime();
    // see docs/architecture/chunks.md
    const { entries, record, told } = await buildBundle(EXPOSED_BUNDLE, exposes, true, 'exposed');
    exposedResult = exposes.map(item => ({
      key: item.key,
      outFileName: entries.get(item.outName)!,
      ...(item.element && { element: item.element }),
      dev: !fedOptions.dev ? undefined : { entryPoint: normalize(item.fileName) },
    }));
    const exposed = { ...record, exposes: exposedResult };
    commitBuiltBundle(cache, EXPOSED_BUNDLE, exposed, paths.canonicalFile, told);
    if (exposes.length > 0) logger.measure(exposedStart, 'Bundling exposed modules');
  }

  cache.runStartedAt = startedAt;
  logger.verbose(`Rebuilt ${selected.length} of ${islands.length} bundles.`);

  // Over every kept file, not only this run's; after the renames so SRI matches the final bytes.
  const integrity: IntegrityMap | undefined = config.features.integrityHashes
    ? computeIntegrityMapCore(
        io,
        builtBundleFiles(cache).map(file => file.fileName),
        outdir
      )
    : undefined;

  return { exposes: exposedResult, integrity };
}

// Records every importer the bundle in flight asks about, with its answers to imports that cross
// into another mapping.
function recordingResolver(
  cache: FederationCache,
  resolver: ResettableMappingResolver,
  bundleName: string,
  own: readonly string[]
): MappingImportResolver {
  return (importedFile, importerFile) => {
    const answer = resolver.decide(importedFile, importerFile);
    const asked = (((cache.stagedDecisions ??= {})[bundleName] ??= {})[importerFile] ??= {});
    if (answer !== undefined) asked[importedFile] = answer;
    // Its own name would make the bundle import itself.
    return answer && !own.includes(answer) ? answer : null;
  };
}

// Node resolution reads the nearest package.json for `imports`, `exports` and `type`, which a
// re-asked decision starts below; core adds it so adapters need not. Only inside the workspace.
function withNearestPackageJsons(io: IoPort, inputs: string[], workspaceRoot: string): string[] {
  const nearest = new Map<string, string | null>();
  const nearestTo = (dir: string): string | null => {
    if (!isUnderDir(dir, workspaceRoot)) return null;
    if (nearest.has(dir)) return nearest.get(dir)!;
    const file = path.join(dir, 'package.json');
    const parent = path.dirname(dir);
    let found: string | null = null;
    if (io.isFile(file)) found = file;
    else if (parent !== dir) found = nearestTo(parent);
    nearest.set(dir, found);
    return found;
  };
  const found = inputs.map(input => nearestTo(path.dirname(input)));
  return [...new Set([...inputs, ...found.filter((file): file is string => file !== null)])];
}

// Only how often the warning repeats, so it may sit beside the cache (AGENTS.md, "Build state").
const warnedNoInputs = new WeakMap<FederationCache, Set<string>>();

// A watcher fed from fb.inputs would miss every save in the bundle. See
// docs/architecture/file-watcher.md.
function warnNoInputs(cache: FederationCache, bundleName: string): void {
  const warned = warnedNoInputs.get(cache) ?? new Set<string>();
  warnedNoInputs.set(cache, warned);
  if (warned.has(bundleName)) return;
  warned.add(bundleName);
  logger.warn(
    `The build adapter reported no inputs for '${bundleName}', so a watcher fed from fb.inputs ` +
      'rebuilds it on no save. Report every file the bundle read in NFBundleResult.inputs.'
  );
}

// Every mapping and exposed entry lands in one outdir, and a disk may ignore case, so a stem taken
// in any case gets the first free `_N`; no stem that is free changes.
function flatOutNames(stems: string[]): string[] {
  const taken = new Set(stems.map(stem => stem.toLowerCase()));
  const emitted = new Set<string>();
  return stems.map(stem => {
    if (!emitted.has(stem.toLowerCase())) {
      emitted.add(stem.toLowerCase());
      return `${stem}.js`;
    }
    let i = 2;
    while (taken.has(`${stem}_${i}`.toLowerCase())) i++;
    taken.add(`${stem}_${i}`.toLowerCase());
    return `${stem}_${i}.js`;
  });
}

function finalizeBundleOutputs(
  io: IoPort,
  { entries, chunks, assets }: BundleOutputs,
  {
    hashEntries,
    outdir,
    chunkFiles,
  }: { hashEntries: boolean; outdir: string; chunkFiles: Required<ChunkFilesConfig> }
): {
  files: string[];
  // A chunk's written base name -> the one the adapter reported.
  builtAs: Record<string, string>;
  entries: Map<string, string>;
  removed: string[];
} {
  const entryFiles = [...entries.values()];
  assertWrittenToOutdir(io, [...entryFiles, ...chunks, ...assets], outdir);
  const entryStems = new Map(
    hashEntries
      ? [...entries].map(([outName, file]) => [
          path.basename(file),
          outName.replace(SCRIPT_EXTENSION, ''),
        ])
      : []
  );
  const renamed = renameByContentCore(
    io,
    outdir,
    chunks.map(chunk => path.basename(chunk)),
    // Only a chunk's rename reaches an entry that keeps its name.
    hashEntries || chunks.length === 0 ? [] : entryFiles.map(entry => path.basename(entry)),
    chunkFiles,
    entryStems
  );
  return {
    files: [...entryFiles, ...chunks, ...assets].map(file => renamedPath(file, renamed)),
    builtAs: Object.fromEntries(
      chunks.map(file => [path.basename(renamedPath(file, renamed)), path.basename(file)])
    ),
    entries: new Map(
      [...entries].map(([outName, file]) => [outName, path.basename(renamedPath(file, renamed))])
    ),
    removed: [...renamed.keys()].flatMap(name => [name, `${name}.map`]),
  };
}

// A renamed file's source map moves with it to `<target>.map`.
function renamedPath(file: string, renamed: Map<string, string>): string {
  const name = path.basename(file);
  const isSourceMap = name.endsWith('.map');
  const source = isSourceMap ? name.slice(0, -'.map'.length) : name;
  const target = renamed.get(source);
  if (!target) return file;
  return path.join(path.dirname(file), isSourceMap ? `${target}.map` : target);
}
