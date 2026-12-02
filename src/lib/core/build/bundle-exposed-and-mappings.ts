import path from 'path';

import type {
  ArtifactInfo,
  ExposesInfo,
  IntegrityMap,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import type { IoPort } from '../../domain/utils/io-port.contract.js';
import type { FederationCache } from '../../domain/core/federation-cache.contract.js';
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
  NFBuildAdapter,
  NFBundleKind,
} from '../../domain/core/build-adapter.contract.js';
import { rewriteChunkImportsCore } from './rewrite-chunk-imports.js';
import { SCRIPT_EXTENSION, type ChunkNames } from '../../domain/core/chunk.js';
import { renameByContentCore } from './rename-by-content.js';
import { adapterEntryPoints, getBuildAdapter } from './build-adapter.js';
import { planMappingBundles } from './mapping-bundle-plan.js';
import { mappingImportResolverFor } from '../../config/mapping-imports.js';
import { mappingRecord, type MappingRecord } from './mapping-record.js';
import { assertWrittenToOutdir, toOutputFiles } from '../output/output-files.js';

// Shared mappings and exposed modules build separately so the bundler cannot factor one chunk out
// of both: the exposed module would keep this build's copy while the import map may serve the
// mapping from another remote, with a copy of its own.
// The exposed build's name is hard-coded in the orchestrator, which registers it for every remote.
const EXPOSED_BUNDLE = 'mapping-or-exposed';

// `key` names the entry in core's messages and records; adapters never see it.
type KeyedEntryPoint = EntryPoint & { key: string };

export async function bundleExposedAndMappings(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  externals: string[],
  modifiedFiles?: string[],
  signal?: AbortSignal
): Promise<ArtifactInfo> {
  return bundleExposedAndMappingsCore(
    { adapter: getBuildAdapter(), io: nodeIo },
    config,
    fedOptions,
    externals,
    modifiedFiles,
    signal
  );
}

export async function bundleExposedAndMappingsCore(
  deps: { adapter: NFBuildAdapter; io?: IoPort },
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  externals: string[],
  modifiedFiles?: string[],
  signal?: AbortSignal
): Promise<ArtifactInfo> {
  if (signal?.aborted) {
    throw new AbortedError('[bundle-exposed-and-mappings] Aborted before bundling');
  }
  const io = deps.io ?? nodeIo;
  const records = new Map(
    Object.entries(config.sharedMappings).map(([mappedPath, mappedImport]) => [
      mappedPath,
      mappingRecord(io, mappedPath, mappedImport, config, fedOptions),
    ])
  );

  const plans = planMappingBundles(config);
  // Exposed modules first, so a collision suffixes the mapping.
  const outNames = flatOutNames([
    ...Object.keys(config.exposes).map(key => path.posix.basename(key)),
    ...plans.flatMap(plan =>
      Object.values(plan.entries).map(key => key.replace(/[^A-Za-z0-9]/g, '_'))
    ),
  ]).values();
  const exposes: Array<KeyedEntryPoint & { element?: string }> = Object.entries(config.exposes).map(
    ([key, expose]) => {
      // Absolute because adapters resolve a relative entry against cwd, not workspaceRoot.
      const fileName = path.resolve(fedOptions.workspaceRoot, expose.file);
      return { fileName, outName: outNames.next().value!, key, element: expose.element };
    }
  );
  const mappingPlans = plans.map(plan => ({
    bundleName: plan.bundleName,
    chunks: plan.chunks,
    entryPoints: Object.entries(plan.entries).map(
      ([entryPoint, mappedImport]): KeyedEntryPoint => ({
        fileName: entryPoint,
        outName: outNames.next().value!,
        key: mappedImport,
      })
    ),
  }));

  // A rebuild calls build without setup, so a context keeps the resolver it was set up with; each
  // run starts its session anew. See docs/architecture/mapping-imports.md.
  const cache = fedOptions.federationCache;
  cache.mappingResolver ??= mappingImportResolverFor(config.sharedMappings, io, cache);
  const resolveMappingImport = cache.mappingResolver;
  resolveMappingImport?.reset();

  const runBuild = async (
    bundleName: string,
    entryPoints: EntryPoint[],
    chunks: boolean,
    kind: NFBundleKind
  ): Promise<BundleOutputs> => {
    if (entryPoints.length === 0) return { entries: new Map(), chunks: [], assets: [] };

    try {
      if (!modifiedFiles) {
        await deps.adapter.setup(bundleName, {
          kind,
          entryPoints: adapterEntryPoints(entryPoints),
          external: externals,
          resolveMappingImport,
          outdir: resolveOutputPath(fedOptions),
          chunks,
        });
      }

      const result = await deps.adapter.build(bundleName, { signal, modifiedFiles });

      if (signal?.aborted) {
        throw new AbortedError('[bundle-exposed-and-mappings] Aborted after bundle');
      }
      const outputs = readBundleOutputs(
        result,
        entryPoints.map(ep => ep.outName)
      );
      cache.bundleInputs = { ...cache.bundleInputs, [bundleName]: result.inputs };
      if (fedOptions.dev && result.inputs.length === 0) warnNoInputs(cache, bundleName);
      return outputs;
    } catch (error) {
      if (!(error instanceof AbortedError)) {
        logger.error('Error building federation artifacts');
      }
      throw error;
    }
  };

  const written: string[] = [];

  // Renamed before the next build runs, so the two never hold the bundler's names at once.
  const collectBundleOutputs = (outputs: BundleOutputs): Map<string, string> => {
    const { files, entries } = finalizeBundleOutputs(io, outputs, {
      hashEntries: !fedOptions.dev,
      outdir: resolveOutputPath(fedOptions),
      chunkNames: config.chunkNames,
    });
    written.push(...files);
    return entries;
  };

  const sharedResult: Array<SharedInfo> = [];

  // Pick shared-mappings
  for (const plan of mappingPlans) {
    logger.info(`Bundling shared mappings with bundle type '${plan.bundleName}'`);
    const start = process.hrtime();
    const results = await runBuild(plan.bundleName, plan.entryPoints, plan.chunks, 'mapping');
    const entryFiles = collectBundleOutputs(results);

    for (const item of plan.entryPoints) {
      const mapping = toSharedMappingInfo(
        item.fileName,
        item.key,
        entryFiles.get(item.outName)!,
        records.get(item.fileName)!,
        fedOptions
      );
      sharedResult.push(mapping);
    }

    logger.measure(start, `Bundling '${plan.bundleName}' shared mappings`);
  }

  if (exposes.length > 0) logger.info('Bundling exposed modules');
  const exposedStart = process.hrtime();
  const exposedResults = await runBuild(EXPOSED_BUNDLE, exposes, config.chunks, 'exposed');
  const exposedFiles = collectBundleOutputs(exposedResults);

  const exposedResult: Array<ExposesInfo> = [];

  // Pick exposed-modules
  for (const item of exposes) {
    exposedResult.push({
      key: item.key,
      outFileName: exposedFiles.get(item.outName)!,
      ...(item.element && { element: item.element }),
      dev: !fedOptions.dev
        ? undefined
        : {
            entryPoint: normalize(item.fileName),
          },
    });
  }

  if (exposes.length > 0) logger.measure(exposedStart, 'Bundling exposed modules');

  const outputPaths = [...new Set(written)];
  // Must run after the renames so SRI matches the final on-disk bytes.
  const integrity: IntegrityMap | undefined = config.features.integrityHashes
    ? computeIntegrityMapCore(io, outputPaths, '')
    : undefined;

  return {
    mappings: sharedResult,
    exposes: exposedResult,
    integrity,
    outputFiles: toOutputFiles(outputPaths, 'browser'),
  };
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

function toSharedMappingInfo(
  mappedPath: string,
  mappedImport: string,
  outFileName: string,
  record: MappingRecord,
  fedOptions: NormalizedFederationOptions
): SharedInfo {
  return {
    packageName: mappedImport,
    outFileName,
    ...record,
    dev: !fedOptions.dev
      ? undefined
      : {
          entryPoint: normalize(path.normalize(mappedPath)),
        },
  };
}
