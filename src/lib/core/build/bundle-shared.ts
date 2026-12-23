import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import {
  installedVersions,
  sharedPackageJsonRepository,
  type PackageInfo,
} from '../../utils/package/package-info.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import type { IntegrityMap, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import type { HashPort, IoPort } from '../../domain/utils/io-port.contract.js';
import { type BuildContext } from '../../domain/core/federation-options.contract.js';
import { logger } from '../../utils/logger.js';
import { formatList } from '../../utils/format-list.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { packageEntryPoints } from './shared-record.js';
import { renameByContentCore } from './rename-by-content.js';
import type { ChunkFilesConfig } from '../../domain/core/chunk.js';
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
  dependencyRootsCore,
  installedDependenciesCore,
  keptBareImportsCore,
  staleCacheReason,
} from '../cache/cache-validity.js';
import { linkedContentSignals } from './resolve-shared-dirs.js';
import { computeIntegrityMapCore } from './compute-integrity.js';
import { assertWrittenToOutdir, toOutputFiles } from '../output/output-files.js';
import { readBundleOutputs } from './read-bundle-outputs.js';
import { resolveOutputPath } from '../../utils/output-path.js';
import { fileURLToPath } from 'url';
import type { NormalizedSharedDependenciesConfig } from '../../domain/config/dependency-config.contract.js';
import type { NFBundleResult } from '../../domain/core/build-adapter.contract.js';
import { adapterEntryPoints, packageFiles, type KeyedEntryPoint } from './build-adapter.js';
import type { SharedBundlePlan } from './shared-bundle-plan.js';
import { resolveModuleFile } from '../../utils/module-file.js';
import { synthesizeCjsNamedExportsEntry } from './synthesize-cjs-exports.js';
import type { FreshRequire } from '../../utils/fresh-require.js';

export interface SharedBundleResult {
  entries: PackageFiles;
  integrity?: IntegrityMap;
  outputFiles: OutputFile[];
  adapterData?: unknown;
}

export async function bundleShared(
  plan: SharedBundlePlan,
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  evaluateModule: FreshRequire
): Promise<SharedBundleResult> {
  return bundleSharedCore(
    {
      io: nodeIo,
      repo: sharedPackageJsonRepository,
      evaluateModule,
    },
    plan,
    config,
    fedOptions
  );
}

interface BundleSharedDeps {
  io: IoPort;
  repo: PackageJsonRepository;
  /** Omitted → no named-export synthesis; CJS packages stay default-only. */
  evaluateModule?: FreshRequire;
}

export async function bundleSharedCore(
  deps: BundleSharedDeps,
  plan: SharedBundlePlan,
  config: NormalizedFederationConfig,
  fedOptions: BuildContext
): Promise<SharedBundleResult> {
  const { bundleName, platform, bareImports, packages } = plan;
  const builderPackageJson = readBuilderPackageJson(deps.io, fileURLToPath(import.meta.url));
  const builderVersion = parseBuilderVersion(builderPackageJson);

  const contentSignals = linkedContentSignals(packages, deps.io);

  const resolvedVersions = installedVersions(packages, deps.repo);

  const checksum = getChecksumCore(
    deps.io,
    fedOptions.workspaceRoot,
    packages,
    config.chunkFiles,
    fedOptions.dev ? '1' : '0',
    builderVersion,
    config.features,
    contentSignals,
    resolvedVersions,
    fedOptions.adapter.sharedCacheKey,
    bareImports.filter(e => config.externals.includes(e)),
    plan.chunks
  );

  const bundleCache = cacheEntryCore(
    deps.io,
    fedOptions.federationCache.cachePath,
    bundleName,
    fedOptions.dev
  );

  const roots = dependencyRootsCore(packages, deps.repo);
  const installedWith = (names: readonly string[]) =>
    installedDependenciesCore(deps.io, roots, names, deps.repo);

  const cacheMetadata = bundleCache.getMetadata(checksum);
  const stale =
    cacheMetadata &&
    staleCacheReason(
      cacheMetadata,
      bareImports,
      installedWith,
      () => dependencyClosureCore(deps.io, roots, deps.repo),
      !!fedOptions.adapter.cacheData
    );
  if (stale) {
    logger.info(`Cached ${bundleName} shared bundle is stale (${stale}), rebuilding.`);
  } else if (cacheMetadata) {
    logger.info(`Checksum of ${bundleName} matched, re-using the cached shared bundle.`);
    bundleCache.copyFiles(resolveOutputPath(fedOptions), cacheMetadata);
    let integrity = cacheMetadata.integrity;
    if (config.features.integrityHashes && !integrity) {
      integrity = computeIntegrityMapCore(deps.io, cacheMetadata.files, bundleCache.dir);
    }
    return {
      entries: cacheMetadata.entries,
      integrity,
      outputFiles: toOutputFiles(cacheMetadata.files, platform, cacheMetadata.chunks),
      adapterData: fedOptions.adapter.cacheData ? deepFreeze(cacheMetadata.adapterData) : undefined,
    };
  }

  bundleCache.clear();
  let loadedForNames = false;
  let namesMayBeOld = false;

  const entryPoints: KeyedEntryPoint[] = Object.entries(packages).flatMap(([name, pkg]) =>
    packageEntryPoints(pkg, deps.repo, platform).map(pi => {
      const encName = pi.packageName.replace(/[^A-Za-z0-9]/g, '_');
      const outName = createOutName(
        deps.io,
        pi,
        checksum,
        fedOptions,
        encName,
        contentSignals[name]!
      );

      // Re-emit named exports of CommonJS packages as static exports. ESM packages are left untouched.
      const { evaluateModule } = deps;
      // A `main` without its extension says nothing about the module format.
      const file = resolveModuleFile(deps.io, pi.entryPoint) ?? pi.entryPoint;
      const synthetic = evaluateModule
        ? synthesizeCjsNamedExportsEntry(
            deps.io,
            module => {
              loadedForNames = true;
              return evaluateModule(module, () => (namesMayBeOld = true));
            },
            { ...pi, entryPoint: file },
            bundleCache.dir,
            outName
          )
        : null;
      return { fileName: synthetic ?? file, outName, name, key: pi.packageName };
    })
  );
  if (entryPoints.length === 0) return { entries: {}, outputFiles: [] };
  const installedDependencies = installedWith(loadedForNames ? [] : bareImports);

  const blamingPackage = async <T>(step: () => Promise<T>): Promise<T> => {
    try {
      return await step();
    } catch (e) {
      reportSharedBundleFailure(e, packages);
      throw e;
    }
  };

  await blamingPackage(() =>
    fedOptions.adapter.setup(bundleName, {
      kind: 'shared',
      entryPoints: adapterEntryPoints(deps.io, entryPoints),
      bareImports,
      outdir: bundleCache.dir,
      chunks: plan.chunks,
      platform,
    })
  );

  let bundleResult: NFBundleResult;
  let adapterData: unknown;
  try {
    bundleResult = await blamingPackage(() => fedOptions.adapter.build(bundleName));
    if (fedOptions.adapter.cacheData) {
      adapterData = toCacheData(await fedOptions.adapter.cacheData(bundleName), bundleName);
    }
  } finally {
    await fedOptions.adapter.dispose(bundleName);
  }

  // From here on, what the adapter wrote is not the package's fault, so no '.skip()' hint.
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
  const chunks = outputs.chunks.map(chunk => path.basename(chunk));
  const renamed = finalizeSharedOutputs(
    deps.io,
    bundleCache.dir,
    entryPoints.map(ep => ep.outName),
    chunks,
    entryStems,
    config.chunkFiles
  );
  for (const ep of entryPoints) ep.outName = renamed.get(ep.outName) ?? ep.outName;
  const persistedFiles = cachedFiles.map(file => renamed.get(file) ?? file);
  const persistedChunks = chunks.map(file => renamed.get(file) ?? file);
  const entries = packageFiles(entryPoints);

  // Must run after finalizeSharedOutputs so SRI matches the bytes copied to dist.
  const integrity = config.features.integrityHashes
    ? computeIntegrityMapCore(deps.io, persistedFiles, bundleCache.dir)
    : undefined;

  const metadata: CacheMetadata = {
    checksum,
    entries,
    files: persistedFiles,
    chunks: persistedChunks,
    integrity,
    builtBareImports: bareImports,
    keptBareImports: keptBareImportsCore(deps.io, bundleCache.dir, persistedFiles, bareImports),
    loadedForNames,
    installedDependencies,
    adapterData,
  };
  // Without its metadata the entry misses, so the next build reads the names again.
  if (!namesMayBeOld) bundleCache.persist(metadata);
  bundleCache.copyFiles(resolveOutputPath(fedOptions), metadata);

  return {
    entries,
    integrity,
    outputFiles: toOutputFiles(persistedFiles, platform, persistedChunks),
    adapterData,
  };
}

function reportSharedBundleFailure(e: unknown, packages: NormalizedSharedDependenciesConfig): void {
  const names = Object.keys(packages);
  logger.error(
    `Error bundling shared ${names.length > 1 ? 'packages' : 'package'} ${formatList(names, 5)}`
  );
  if (e instanceof Error) {
    logger.error(e.message);
  }

  logger.notice(
    'Usually a shared Node.js package; Native Federation builds for the browser. ' +
      'Move it to devDependencies or leave it out with fromPackageJson(...).skip([...]).'
  );
  const unreached = packagesPublishedUnreached(packages);
  if (unreached.length > 0) {
    logger.notice(
      `Entry points of ${unreached.join(', ')} are published though nothing imports them ` +
        '(secondaries.prune: false or include). One of them may import an uninstalled package, ' +
        'e.g. an optional peer: leave it out with secondaries.exclude.'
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

// One of their entry points is published though nothing imports it, so one that imports an
// uninstalled optional peer fails the bundle (core#195).
function packagesPublishedUnreached(packages: NormalizedSharedDependenciesConfig): string[] {
  return Object.entries(packages)
    .filter(([, pkg]) => !pkg.custom)
    .filter(([, pkg]) => Object.values(pkg.entryPoints).some(ep => ep.prune === false))
    .map(([name]) => `'${name}'`);
}

// An asset is never rewritten or renamed, a script among them too.
function finalizeSharedOutputs(
  io: IoPort,
  bundleDir: string,
  entries: string[],
  chunks: string[],
  entryStems: Map<string, string>,
  chunkFiles: Required<ChunkFilesConfig>
): Map<string, string> {
  // Chunks and production entries are published under their file name, so the name has to say
  // what the bytes are.
  const renamed = new Map<string, string>();
  const renames = renameByContentCore(
    io,
    bundleDir,
    chunks,
    entries.filter(file => !entryStems.has(file)),
    chunkFiles,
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
  checksum: string,
  fedOptions: BuildContext,
  encName: string,
  contentSignal: string
) {
  const hashBase =
    pi.version +
    '_' +
    toWorkspaceRelative(fedOptions.workspaceRoot, pi.entryPoint) +
    '_' +
    checksum +
    (contentSignal ? '_' + contentSignal : '');
  const hash = hashBuildMetadata(io, hashBase);

  const outName = fedOptions.dev ? `${encName}.${hash}-dev.js` : `${encName}.${hash}.js`;
  return outName;
}
