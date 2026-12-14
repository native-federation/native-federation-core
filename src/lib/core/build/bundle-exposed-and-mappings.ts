import path from 'path';

import type { ArtifactInfo, IntegrityMap } from '../../domain/core/federation-info.contract.js';
import type { IoPort } from '../../domain/utils/io-port.contract.js';
import type {
  BuiltBundle,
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
import { type NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import { AbortedError } from '../../utils/errors.js';
import type {
  EntryPoint,
  MappingImportResolver,
  NFBuildAdapter,
  NFBundleKind,
  NFBundleResult,
} from '../../domain/core/build-adapter.contract.js';
import { rewriteChunkImportsCore } from './rewrite-chunk-imports.js';
import { SCRIPT_EXTENSION, type ChunkNames } from '../../domain/core/chunk.js';
import { renameByContentCore } from './rename-by-content.js';
import {
  adapterEntryPoints,
  getBuildAdapter,
  packageFiles,
  type KeyedEntryPoint,
} from './build-adapter.js';
import { planMappingBundles } from './mapping-bundle-plan.js';
import { mappingImportResolverFor } from '../../config/mapping-imports.js';
import { assertWrittenToOutdir, toOutputFiles } from '../output/output-files.js';
import {
  builtBundleFiles,
  commitBuiltBundle,
  markUnfinished,
  startBundleRun,
} from '../cache/federation-cache.js';
import { reaskDecisions, selectBundles, selectionPaths } from './select-bundles.js';

// Shared mappings and exposed modules build separately so the bundler cannot factor one chunk out
// of both: the exposed module would keep this build's copy while the import map may serve the
// mapping from another remote, with a copy of its own.
// The exposed build's name is hard-coded in the orchestrator, which registers it for every remote.
const EXPOSED_BUNDLE = 'mapping-or-exposed';

// Idempotent: a rebuild records its files before anything can throw; a direct call still does.
export function startExposedAndMappingRun(
  config: NormalizedFederationConfig,
  cache: FederationCache,
  modifiedFiles: string[] | undefined
): void {
  const bundleNames = planMappingBundles(config).map(plan => plan.bundleName);
  startBundleRun(cache, [...bundleNames, EXPOSED_BUNDLE], modifiedFiles);
}

export async function bundleExposedAndMappings(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  bareImports: string[],
  modifiedFiles?: string[],
  signal?: AbortSignal
): Promise<ArtifactInfo> {
  return bundleExposedAndMappingsCore(
    { adapter: getBuildAdapter(), io: nodeIo },
    config,
    fedOptions,
    bareImports,
    modifiedFiles,
    signal
  );
}

export async function bundleExposedAndMappingsCore(
  deps: { adapter: NFBuildAdapter; io?: IoPort },
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  bareImports: string[],
  modifiedFiles?: string[],
  signal?: AbortSignal
): Promise<ArtifactInfo> {
  if (signal?.aborted) {
    throw new AbortedError('[bundle-exposed-and-mappings] Aborted before bundling');
  }
  const io = deps.io ?? nodeIo;
  const plans = planMappingBundles(config);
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
  const bundleNames = [...mappingPlans.map(plan => plan.bundleName), EXPOSED_BUNDLE];
  startExposedAndMappingRun(config, cache, modifiedFiles);
  const tableKey = resolver?.tableKey() ?? '';
  const selection = modifiedFiles
    ? selectRebuild(
        io,
        cache,
        resolver,
        tableKey,
        mappingPlans,
        bundleNames,
        modifiedFiles.length === 0 ? [] : (cache.unselected ?? [])
      )
    : 'all';
  const isSelected = (bundle: string) => selection === 'all' || selection.has(bundle);
  markUnfinished(cache, bundleNames.filter(isSelected));
  cache.unselected = [];

  // Returns each entry's final file name, renamed before the next bundle builds, so the two never
  // hold the bundler's names at once.
  const buildBundle = async (
    bundleName: string,
    entryPoints: EntryPoint[],
    chunks: boolean,
    kind: NFBundleKind
  ): Promise<{ entries: Map<string, string>; record: BuiltBundle }> => {
    if (entryPoints.length === 0) {
      return { entries: new Map(), record: { inputs: [], files: [], decisions: {} } };
    }

    let result: NFBundleResult;
    let outputs: BundleOutputs;
    try {
      if (!modifiedFiles) {
        await deps.adapter.setup(bundleName, {
          kind,
          entryPoints: adapterEntryPoints(entryPoints),
          bareImports,
          resolveMappingImport: resolver && recordingResolver(cache, resolver, bundleName),
          outdir,
          chunks,
        });
      }

      cache.stagedDecisions = { ...cache.stagedDecisions, [bundleName]: {} };
      result = await deps.adapter.build(bundleName, {
        signal,
        modifiedFiles: modifiedFiles && cache.pendingFiles?.[bundleName],
      });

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

    const { files, entries } = finalizeBundleOutputs(io, outputs, {
      hashEntries: !fedOptions.dev,
      outdir,
      chunkNames: config.chunkNames,
    });
    if (fedOptions.dev && result.inputs.length === 0) warnNoInputs(cache, bundleName);
    return {
      entries,
      record: {
        inputs: withPackageScopes(io, result.inputs),
        files: toOutputFiles(files, 'browser'),
        decisions: cache.stagedDecisions[bundleName] ?? {},
      },
    };
  };

  for (const plan of mappingPlans.filter(plan => isSelected(plan.bundleName))) {
    logger.info(`Bundling shared mappings with bundle type '${plan.bundleName}'`);
    const start = process.hrtime();
    const { entries, record } = await buildBundle(
      plan.bundleName,
      plan.entryPoints,
      plan.chunks,
      'mapping'
    );
    commitBuiltBundle(cache, plan.bundleName, record);
    const built = plan.entryPoints.map(ep => ({ ...ep, outName: entries.get(ep.outName)! }));
    cache.mappingEntryFiles = { ...cache.mappingEntryFiles, ...packageFiles(built) };

    logger.measure(start, `Bundling '${plan.bundleName}' shared mappings`);
  }

  let exposedResult = cache.builtBundles?.[EXPOSED_BUNDLE]?.exposes ?? [];
  if (isSelected(EXPOSED_BUNDLE)) {
    if (exposes.length > 0) logger.info('Bundling exposed modules');
    const exposedStart = process.hrtime();
    // see docs/architecture/chunks.md
    const { entries, record } = await buildBundle(EXPOSED_BUNDLE, exposes, true, 'exposed');
    exposedResult = exposes.map(item => ({
      key: item.key,
      outFileName: entries.get(item.outName)!,
      ...(item.element && { element: item.element }),
      dev: !fedOptions.dev ? undefined : { entryPoint: normalize(item.fileName) },
    }));
    commitBuiltBundle(cache, EXPOSED_BUNDLE, { ...record, exposes: exposedResult });
    if (exposes.length > 0) logger.measure(exposedStart, 'Bundling exposed modules');
  }

  cache.mappingTable = tableKey;
  logger.verbose(
    `Rebuilt ${bundleNames.filter(isSelected).length} of ${bundleNames.length} bundles.`
  );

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

// A selective rebuild needs every bundle's record; a changed mapping table rebuilds all.
function selectRebuild(
  io: IoPort,
  cache: FederationCache,
  resolver: ResettableMappingResolver | undefined,
  tableKey: string,
  plans: ReadonlyArray<{ bundleName: string; entryPoints: EntryPoint[] }>,
  bundleNames: string[],
  modifiedFiles: string[]
): ReadonlySet<string> | 'all' {
  const flipped = resolver ? reaskDecisions(cache, resolver, bundleNames) : new Set<string>();
  if (cache.mappingTable !== tableKey) return 'all';
  return selectBundles(
    bundleNames,
    cache.builtBundles ?? {},
    cache.unfinished ?? [],
    flipped,
    modifiedFiles,
    selectionPaths(io, plans)
  );
}

// Records the answers to imports that cross into another mapping, for the bundle in flight.
function recordingResolver(
  cache: FederationCache,
  resolver: ResettableMappingResolver,
  bundleName: string
): MappingImportResolver {
  return (importedFile, importerFile) => {
    const answer = resolver.decide(importedFile, importerFile);
    if (answer !== undefined) {
      const staged = (cache.stagedDecisions ??= {});
      (staged[bundleName] ??= {})[`${importerFile}\0${importedFile}`] = answer;
    }
    return answer ?? null;
  };
}

// Node resolution reads the nearest package.json for `imports`, `exports` and `type`, which a
// re-asked decision starts below; core adds it so adapters need not.
function withPackageScopes(io: IoPort, inputs: string[]): string[] {
  const scopes = new Map<string, string | null>();
  const scopeOf = (dir: string): string | null => {
    let scope = scopes.get(dir);
    if (scope !== undefined) return scope;
    const file = path.join(dir, 'package.json');
    const parent = path.dirname(dir);
    scope = io.isFile(file) ? file : parent === dir ? null : scopeOf(parent);
    scopes.set(dir, scope);
    return scope;
  };
  const found = inputs.map(input => scopeOf(path.dirname(input)));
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
    chunkNames,
  }: { hashEntries: boolean; outdir: string; chunkNames: ChunkNames }
): { files: string[]; entries: Map<string, string> } {
  const entryFiles = [...entries.values()];
  assertWrittenToOutdir(io, [...entryFiles, ...chunks, ...assets], outdir);
  // A bundler may emit a chunk for a dynamic import even when told not to split.
  if (chunks.length > 0) {
    const chunkFiles = new Set(chunks.map(chunk => path.basename(chunk)));
    for (const entryFile of entryFiles) {
      rewriteChunkImportsCore(io, entryFile, chunkFiles, chunkNames.importPrefix);
    }
  }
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
    chunkNames,
    entryStems
  );
  return {
    files: [...entryFiles, ...chunks, ...assets].map(file => renamedPath(file, renamed)),
    entries: new Map(
      [...entries].map(([outName, file]) => [outName, path.basename(renamedPath(file, renamed))])
    ),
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
