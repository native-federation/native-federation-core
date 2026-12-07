import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { sharedPackageJsonRepository, type PackageInfo } from '../../utils/package/package-info.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import type {
  IntegrityMap,
  OutputFile,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import type { HashPort, IoPort } from '../../domain/utils/io-port.contract.js';
import { type NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import { logger } from '../../utils/logger.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { sharedBundleExternals } from './default-external-list.js';
import { buildResult, resolveSharedVersions, sharedPackageInfos } from './shared-record.js';
import type { ChunkNames } from '../../domain/core/chunk.js';
import { rewriteChunkImportsCore } from './rewrite-chunk-imports.js';
import { renameByContentCore } from './rename-by-content.js';
import { hashBuildMetadata } from '../../utils/hash.js';
import {
  cacheEntryCore,
  getChecksumCore,
  parseBuilderVersion,
  readBuilderPackageJson,
  toWorkspaceRelative,
  type CacheMetadata,
} from '../cache/cache-persistence.js';
import {
  dependencyClosureCore,
  keptBareImportsCore,
  staleCacheReason,
} from '../cache/cache-validity.js';
import { linkedContentSignals } from './resolve-shared-dirs.js';
import { computeIntegrityMapCore } from './compute-integrity.js';
import { assertWrittenToOutdir, toOutputFiles } from '../output/output-files.js';
import { readBundleOutputs } from './read-bundle-outputs.js';
import { resolveOutputPath } from '../../utils/output-path.js';
import { fileURLToPath } from 'url';
import type { NormalizedDependencyConfig } from '../../domain/config/dependency-config.contract.js';
import type {
  EntryPoint,
  NFBuildAdapter,
  NFBundleResult,
} from '../../domain/core/build-adapter.contract.js';
import { adapterEntryPoints, getBuildAdapter } from './build-adapter.js';
import { synthesizeCjsNamedExportsEntry, type ModuleEvaluator } from './synthesize-cjs-exports.js';
import { createRequire } from 'module';
import { inferPackageFromSecondary } from '../../utils/normalize.js';

export interface SharedBundleResult {
  shared: SharedInfo[];
  integrity?: IntegrityMap;
  outputFiles: OutputFile[];
  adapterData?: unknown;
}

export async function bundleShared(
  sharedBundles: Record<string, NormalizedDependencyConfig>,
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  bareImports: string[],
  buildOptions: { platform: 'browser' | 'node'; bundleName: string; chunks: boolean }
): Promise<SharedBundleResult> {
  const requireFromWorkspace = createRequire(path.join(fedOptions.workspaceRoot, 'index.js'));
  return bundleSharedCore(
    {
      io: nodeIo,
      repo: sharedPackageJsonRepository,
      adapter: getBuildAdapter(),
      evaluateModule: (absPath: string) => requireFromWorkspace(absPath),
    },
    sharedBundles,
    config,
    fedOptions,
    bareImports,
    buildOptions
  );
}

interface BundleSharedDeps {
  io: IoPort;
  repo: PackageJsonRepository;
  adapter: NFBuildAdapter;
  /**
   * Loads a module by absolute path at build time (Node `require`) and returns its
   * runtime exports, from which a CJS package's named exports are then enumerated.
   * Omitted → no named-export synthesis; CJS packages stay default-only.
   */
  evaluateModule?: ModuleEvaluator;
}

export async function bundleSharedCore(
  deps: BundleSharedDeps,
  sharedBundles: Record<string, NormalizedDependencyConfig>,
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  bareImports: string[],
  buildOptions: { platform: 'browser' | 'node'; bundleName: string; chunks: boolean }
): Promise<SharedBundleResult> {
  const builderPackageJson = readBuilderPackageJson(deps.io, fileURLToPath(import.meta.url));
  const builderVersion = parseBuilderVersion(builderPackageJson);

  const contentSignals = linkedContentSignals(sharedBundles, deps.io);

  const resolvedVersions = resolveSharedVersions(sharedBundles, deps.repo);
  warnUnversionedPackageInfos(sharedBundles, resolvedVersions);

  const checksum = getChecksumCore(
    deps.io,
    fedOptions.workspaceRoot,
    sharedBundles,
    config.chunkNames,
    fedOptions.dev ? '1' : '0',
    builderVersion,
    config.features,
    contentSignals,
    resolvedVersions,
    deps.adapter.sharedCacheKey,
    bareImports.filter(e => config.externals.includes(e)),
    buildOptions.chunks
  );

  const bundleCache = cacheEntryCore(
    deps.io,
    fedOptions.federationCache.cachePath,
    buildOptions.bundleName,
    fedOptions.dev
  );

  const builtBareImports = sharedBundleExternals(
    buildOptions.platform,
    config.features.ignoreUnusedDeps,
    bareImports
  );

  const cacheMetadata = bundleCache.getMetadata(checksum);
  const stale =
    cacheMetadata &&
    staleCacheReason(
      cacheMetadata,
      builtBareImports,
      () => dependencyClosureCore(deps.io, sharedBundles, deps.repo),
      !!deps.adapter.cacheData
    );
  if (stale) {
    logger.info(`Cached ${buildOptions.bundleName} shared bundle is stale (${stale}), rebuilding.`);
  } else if (cacheMetadata) {
    logger.info(
      `Checksum of ${buildOptions.bundleName} matched, re-using the cached shared bundle.`
    );
    bundleCache.copyFiles(resolveOutputPath(fedOptions), cacheMetadata);
    let integrity = cacheMetadata.integrity;
    if (config.features.integrityHashes && !integrity) {
      integrity = computeIntegrityMapCore(deps.io, cacheMetadata.files, bundleCache.dir);
    }
    return {
      shared: cacheMetadata.shared,
      integrity,
      outputFiles: toOutputFiles(cacheMetadata.files, buildOptions.platform),
      adapterData: deps.adapter.cacheData ? deepFreeze(cacheMetadata.adapterData) : undefined,
    };
  }

  bundleCache.clear();

  const packageInfos = sharedPackageInfos(
    sharedBundles,
    deps.repo,
    buildOptions.platform,
    resolvedVersions
  );

  const configState = `BUNDLER_CHUNKS;${builderVersion};${JSON.stringify(hashedConfig(config, fedOptions.workspaceRoot))}`;

  const entryPoints: EntryPoint[] = packageInfos.map(pi => {
    const encName = pi.packageName.replace(/[^A-Za-z0-9]/g, '_');
    const outName = createOutName(
      deps.io,
      pi,
      configState,
      fedOptions,
      encName,
      contentSignals[pi.packageName] ?? ''
    );

    // Re-emit named exports of CommonJS packages as static exports. ESM packages are left untouched.
    const synthetic = deps.evaluateModule
      ? synthesizeCjsNamedExportsEntry(deps.io, deps.evaluateModule, pi, bundleCache.dir, outName)
      : null;
    return { fileName: synthetic ?? pi.entryPoint, outName };
  });

  const fullOutputPath = resolveOutputPath(fedOptions);

  const blamingPackage = async <T>(step: () => Promise<T>): Promise<T> => {
    try {
      return await step();
    } catch (e) {
      reportSharedBundleFailure(e, sharedBundles, config.features.ignoreUnusedDeps);
      throw e;
    }
  };

  await blamingPackage(() =>
    deps.adapter.setup(buildOptions.bundleName, {
      kind: 'shared',
      entryPoints: adapterEntryPoints(entryPoints),
      bareImports: builtBareImports,
      outdir: bundleCache.dir,
      chunks: buildOptions.chunks,
      platform: buildOptions.platform,
    })
  );

  let bundleResult: NFBundleResult;
  let adapterData: unknown;
  try {
    bundleResult = await blamingPackage(() => deps.adapter.build(buildOptions.bundleName));
    if (deps.adapter.cacheData) {
      adapterData = toCacheData(
        await deps.adapter.cacheData(buildOptions.bundleName),
        buildOptions.bundleName
      );
    }
  } finally {
    await deps.adapter.dispose(buildOptions.bundleName);
  }

  // From here on, what the adapter wrote is not the package's fault, so no 'skip' hint.
  const outputs = readBundleOutputs(
    bundleResult,
    entryPoints.map(ep => ep.outName)
  );
  const cachedFiles = bundleResult.outputs.map(output => path.basename(output.fileName));
  assertWrittenToOutdir(deps.io, cachedFiles, bundleCache.dir);
  // Re-key entry files (version-based names) to a hash of their final content, so a changed
  // bundle always gets a new name and never reuses a stale cached one. The stem is core's own
  // `<encName>`, whatever file name the adapter chose.
  const entryStems = new Map(
    fedOptions.dev
      ? []
      : entryPoints.map(
          ep =>
            [path.basename(outputs.entries.get(ep.outName)!), ep.outName.split('.')[0]!] as const
        )
  );
  // An adapter may name an entry itself; from here on it goes by that name.
  for (const ep of entryPoints) ep.outName = path.basename(outputs.entries.get(ep.outName)!);
  const renamed = finalizeSharedOutputs(
    deps.io,
    bundleCache.dir,
    entryPoints.map(ep => ep.outName),
    outputs.chunks.map(chunk => path.basename(chunk)),
    entryStems,
    config.chunkNames
  );
  for (const ep of entryPoints) ep.outName = renamed.get(ep.outName) ?? ep.outName;
  const persistedFiles = cachedFiles.map(file => renamed.get(file) ?? file);

  const outFileNames = entryPoints.map(ep => path.join(fullOutputPath, ep.outName));

  const result = buildResult(packageInfos, sharedBundles, outFileNames);

  // Must run after finalizeSharedOutputs so SRI matches the bytes copied to dist.
  const integrity = config.features.integrityHashes
    ? computeIntegrityMapCore(deps.io, persistedFiles, bundleCache.dir)
    : undefined;

  const metadata: CacheMetadata = {
    checksum,
    shared: result,
    files: persistedFiles,
    integrity,
    builtBareImports,
    keptBareImports: keptBareImportsCore(
      deps.io,
      bundleCache.dir,
      persistedFiles,
      builtBareImports
    ),
    adapterData,
  };
  bundleCache.persist(metadata);
  bundleCache.copyFiles(resolveOutputPath(fedOptions), metadata);

  return {
    shared: result,
    integrity,
    outputFiles: toOutputFiles(persistedFiles, buildOptions.platform),
    adapterData,
  };
}

// Paths go in workspace-relative, so one workspace at two roots gets one set of names. packageJson
// stays out: each name already hashes the entry point it resolved to, and the checksum keys it.
function hashedConfig(
  config: NormalizedFederationConfig,
  workspaceRoot: string
): NormalizedFederationConfig {
  const shared = Object.fromEntries(
    Object.entries(config.shared).map(([key, { packageJson: _packageJson, ...cfg }]) => [
      key,
      cfg.packageInfo
        ? {
            ...cfg,
            packageInfo: {
              ...cfg.packageInfo,
              entryPoint: toWorkspaceRelative(workspaceRoot, cfg.packageInfo.entryPoint),
            },
          }
        : cfg,
    ])
  );
  const sharedMappings = Object.fromEntries(
    Object.entries(config.sharedMappings).map(([name, pkg]) => [
      name,
      {
        ...pkg,
        entryPoints: Object.fromEntries(
          Object.entries(pkg.entryPoints).map(([specifier, file]) => [
            specifier,
            toWorkspaceRelative(workspaceRoot, file),
          ])
        ),
      },
    ])
  );
  // An exposed file may be given relative to the workspace root, so resolve before relativizing.
  const exposes = Object.fromEntries(
    Object.entries(config.exposes).map(([key, entry]) => [
      key,
      {
        ...entry,
        file: toWorkspaceRelative(workspaceRoot, path.resolve(workspaceRoot, entry.file)),
      },
    ])
  );
  return { ...config, shared, sharedMappings, exposes };
}

function warnUnversionedPackageInfos(
  sharedBundles: Record<string, NormalizedDependencyConfig>,
  resolvedVersions: Record<string, string>
): void {
  for (const [key, cfg] of Object.entries(sharedBundles)) {
    if (!cfg.packageInfo || resolvedVersions[key]) continue;
    logger.warn(
      `Shared '${key}' names its file, and its package has no version: ` +
        `remoteEntry.json records ${cfg.version ?? 'no version'}. Set version on the package.`
    );
  }
}

function reportSharedBundleFailure(
  e: unknown,
  sharedBundles: Record<string, NormalizedDependencyConfig>,
  ignoreUnusedDeps: boolean
): void {
  logger.error('Error bundling shared npm package');
  if (e instanceof Error) {
    logger.error(e.message);
  }

  logger.notice(
    'Usually a shared Node.js package; Native Federation builds for the browser. ' +
      "Move it to devDependencies or add it to 'skip'."
  );
  const unreached = packagesPublishedUnreached(sharedBundles, ignoreUnusedDeps);
  if (unreached.length > 0) {
    logger.notice(
      `Entry points of ${unreached.join(', ')} are published though nothing imports them ` +
        "(secondaries.prune: false or include, or 'ignoreUnusedDeps: false'). One of them may " +
        'import an uninstalled package, e.g. an optional peer: leave it out with ' +
        'secondaries.exclude.'
    );
  }
  logger.notice('Run in verbose mode for the full error. More details: https://bit.ly/nf-issue');

  logger.verbose(e);
}

// Round-tripped on a fresh build too, so the adapter reads the shape a cache hit hands back (a Set
// becomes {}). null keeps the key, whose absence marks an entry written without the data.
function toCacheData(data: unknown, bundleName: string): unknown {
  const notSerializable = (reason: string, cause?: unknown) =>
    new Error(
      `The build adapter's cacheData for '${bundleName}' is not JSON-serializable: ${reason}`,
      { cause }
    );

  let json: string | undefined;
  try {
    json = JSON.stringify(data ?? null);
  } catch (e) {
    throw notSerializable((e as Error).message, e);
  }
  // A function or symbol stringifies to undefined instead of throwing.
  if (json === undefined) throw notSerializable(`it returned a ${typeof data}`);
  return deepFreeze(JSON.parse(json));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

// One of their secondaries is published though nothing imports it, so one that imports an
// uninstalled optional peer fails the bundle (core#195).
function packagesPublishedUnreached(
  sharedBundles: Record<string, NormalizedDependencyConfig>,
  ignoreUnusedDeps: boolean
): string[] {
  const roots = Object.entries(sharedBundles)
    .filter(([key, cfg]) => key !== inferPackageFromSecondary(key) && !cfg.packageInfo)
    .filter(([, cfg]) => cfg.prune === false || !ignoreUnusedDeps)
    .map(([key]) => `'${inferPackageFromSecondary(key)}'`);
  return [...new Set(roots)];
}

// An asset is never rewritten or renamed, a script among them too.
function finalizeSharedOutputs(
  io: IoPort,
  bundleDir: string,
  entries: string[],
  chunks: string[],
  entryStems: Map<string, string>,
  chunkNames: ChunkNames
): Map<string, string> {
  const chunkFiles = new Set(chunks);

  for (const file of [...entries, ...chunks]) {
    rewriteChunkImportsCore(io, path.join(bundleDir, file), chunkFiles, chunkNames.importPrefix);
  }

  // Chunks and production entries are published under their file name, so the name has to say
  // what the bytes are.
  const renamed = new Map<string, string>();
  const renames = renameByContentCore(
    io,
    bundleDir,
    chunks,
    entries.filter(file => !entryStems.has(file)),
    chunkNames,
    entryStems
  );
  for (const [file, target] of renames) {
    renamed.set(file, target);
    renamed.set(`${file}.map`, `${target}.map`);
  }
  return renamed;
}

function createOutName(
  io: HashPort,
  pi: PackageInfo,
  configState: string,
  fedOptions: NormalizedFederationOptions,
  encName: string,
  contentSignal = ''
) {
  const hashBase =
    pi.version +
    '_' +
    toWorkspaceRelative(fedOptions.workspaceRoot, pi.entryPoint) +
    '_' +
    configState +
    (contentSignal ? '_' + contentSignal : '');
  const hash = hashBuildMetadata(io, hashBase);

  const outName = fedOptions.dev ? `${encName}.${hash}-dev.js` : `${encName}.${hash}.js`;
  return outName;
}
