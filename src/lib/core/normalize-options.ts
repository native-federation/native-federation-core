import type {
  DeclaredFederationConfig,
  NormalizedFederationConfig,
  SharedMappingsConfig,
  UnresolvedFederationConfig,
} from '../domain/config/federation-config.contract.js';
import type {
  NFAdapterOptions,
  NormalizedFederationOptions,
} from '../domain/core/federation-options.contract.js';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import { publishedPackages } from '../config/discovery/published-packages.js';
import { versionMappingPackages } from '../config/mapping-version.js';
import { listedMappings } from '../config/expand-mappings.js';
import {
  publishedMappings,
  warnOnPublishedMappings,
} from '../config/discovery/published-mappings.js';
import { assertMappingNames } from '../config/validate-mappings.js';
import {
  assertOneSpecifierPerFile,
  groupMappingPackages,
  mappingEntryOf,
  mappingTable,
} from '../config/select-mappings.js';
import { readMappings, mappingPackagesOf } from '../config/resolve-mappings.js';
import type { NFBuildAdapter } from '../domain/core/build-adapter.contract.js';
import { createFederationCache } from './cache/federation-cache.js';
import { getDefaultCachePath } from './cache/cache-persistence.js';
import { resolveEntryPoints, walk } from '../config/discovery/walk.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { logger } from '../utils/logger.js';
import { normalizePackageName } from '../utils/normalize.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { assertValidChunkFiles } from './chunk-files.js';
import { isUnderDir } from '../utils/path-patterns.js';
import { findAliasFileCore, resolveTsConfigCore } from '../config/project-paths.js';
import { requireProvider } from '../utils/require-provider.js';
import type { ProviderOptions } from '../domain/core/providers.contract.js';
import type { FederationCache } from '../domain/core/federation-cache.contract.js';
import type {
  NormalizedSharedDependenciesConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import { DECLARED_CONFIG_VERSION } from '../config/with-native-federation.js';
import { dropExternalDeclarations } from '../config/drop-external-declarations.js';
import { dropMappedShared } from '../config/drop-mapped-shared.js';
import { readShared, resolveSharedConfig, warnSplitPools } from '../config/resolve-shared.js';
import { readBuilder } from '../config/select-packages.js';

type ConfigLoader = (fullConfigPath: string) => Promise<DeclaredFederationConfig | undefined>;

const defaultConfigLoader: ConfigLoader = async fullConfigPath =>
  (await import(pathToFileURL(fullConfigPath).href))?.default;

interface NormalizeFederationDeps {
  io: FileReaderPort & GlobPort;
  loadConfig: ConfigLoader;
  repo?: PackageJsonRepository;
}

interface NormalizedRun {
  config: NormalizedFederationConfig;
  options: NormalizedFederationOptions;
  federationCache: FederationCache;
}

export async function normalizeFederationOptions(
  options: NFAdapterOptions,
  adapter?: Pick<NFBuildAdapter, 'externals'>
): Promise<NormalizedRun> {
  return normalizeFederationOptionsCore(
    { io: nodeIo, loadConfig: defaultConfigLoader },
    options,
    adapter
  );
}

export async function normalizeFederationOptionsCore(
  given: NormalizeFederationDeps,
  options: NFAdapterOptions,
  adapter?: Pick<NFBuildAdapter, 'externals'>
): Promise<NormalizedRun> {
  const deps: NormalizeDeps = {
    ...given,
    repo: given.repo ?? createPackageJsonRepository(given.io),
  };
  const paths = resolveRunPaths(deps.io, options);
  const { declared: loaded, cacheFolder } = await loadDeclaredConfig(deps, paths);
  const declared = await fromBuilders(loaded, { workspaceRoot: paths.workspaceRoot });
  const providerOptions = createProviderOptions(deps.io, paths, declared);
  // A new list leaves the user's array untouched; the Set stops a second normalize adding twice.
  const externals = [...new Set([...declared.externals, ...(adapter?.externals ?? [])])];
  const shared = resolveSharedConfig(deps, declared, paths.workspaceRoot, externals);
  const selected = selectMappings(deps.io, declared, shared, paths.workspaceRoot);
  const normalized = normalizeRunOptions(options, paths, selected);
  // A new cache per call, so the first build after an init is a full one.
  const federationCache = createFederationCache(
    path.join(resolveCacheRoot(deps.io, paths.workspaceRoot, options.cacheRoot), cacheFolder)
  );

  const config = await pruneToReached(
    deps,
    options,
    paths,
    selected,
    externals,
    providerOptions,
    federationCache
  );
  await attachAnalysis(options, providerOptions, federationCache, config);

  const resolved = finishMappings(deps.io, config, paths.workspaceRoot);
  // On what is published, as the pool throw sees it.
  warnSplitPools(resolved.shared, resolved.sharedMappings);
  const run = { options: normalized, federationCache };
  if (!adapter?.externals?.length) return { config: resolved, ...run };
  return { config: { ...resolved, externals }, ...run };
}

type NormalizeDeps = Required<NormalizeFederationDeps>;

interface RunPaths {
  workspaceRoot: string;
  tsConfig: string | null;
  fullConfigPath: string;
}

function resolveRunPaths(io: FileReaderPort, options: NFAdapterOptions): RunPaths {
  const workspaceRoot = toDiskCaseCore(io, path.resolve(options.workspaceRoot));
  const tsConfig = options.tsConfig
    ? resolveTsConfigCore(io, workspaceRoot, options.tsConfig)
    : null;

  const fullConfigPath = path.join(workspaceRoot, options.federationConfig);

  if (!io.exists(fullConfigPath)) {
    throw new Error(
      `No federation config at ${fullConfigPath}; create it or fix the adapter option \`federationConfig\`.`
    );
  }
  return { workspaceRoot, tsConfig, fullConfigPath };
}

async function loadDeclaredConfig(
  deps: NormalizeFederationDeps,
  { fullConfigPath }: RunPaths
): Promise<{ declared: DeclaredFederationConfig; cacheFolder: string }> {
  const declared = await deps.loadConfig(fullConfigPath);
  if (!declared) {
    throw new Error(
      `${fullConfigPath} has no default export; export the withNativeFederation() result as default`
    );
  }
  assertDeclaredByThisCore(fullConfigPath, declared);

  if (!declared.name) throw new Error(`Set \`name\` in ${fullConfigPath}`);
  // An empty folder name would put this project's cache entries in the shared cache root.
  const cacheFolder = normalizePackageName(declared.name);
  if (!cacheFolder) {
    throw new Error(
      `\`name\` in ${fullConfigPath} names the project's cache folder; use letters or digits`
    );
  }
  assertValidChunkFiles(declared.chunkFiles);
  return { declared, cacheFolder };
}

// The declared config with the value each builder's get() resolves to.
type ReadFederationConfig = Omit<
  DeclaredFederationConfig,
  'version' | 'shared' | 'sharedMappings'
> & {
  version?: string;
  shared?: SharedDependenciesConfig;
  sharedMappings?: SharedMappingsConfig;
};

// A new object: the loaded config is the config module's cached default export, and get() reads
// the files as they are now.
async function fromBuilders(
  declared: DeclaredFederationConfig,
  context: { workspaceRoot: string }
): Promise<ReadFederationConfig> {
  return {
    ...declared,
    version: await readBuilder(
      declared.version,
      context,
      'version',
      'a string or versionFromPackageJson()'
    ),
    shared: await readShared(declared.shared, context),
    sharedMappings: await readMappings(declared.sharedMappings, context),
  };
}

function createProviderOptions(
  io: FileReaderPort,
  { workspaceRoot, tsConfig }: RunPaths,
  declared: ReadFederationConfig
): ProviderOptions {
  return {
    workspaceRoot,
    aliasSource: tsConfig ?? findAliasFileCore(io, workspaceRoot),
    tsConfig,
    platform: declared.platform,
  };
}

function selectMappings(
  io: FileReaderPort,
  declared: ReadFederationConfig,
  shared: NormalizedSharedDependenciesConfig,
  workspaceRoot: string
): UnresolvedFederationConfig {
  const mappingPackages = mappingPackagesOf(declared.sharedMappings);
  // A new object: the loaded config is the config module's cached default export.
  const { $version: _format, shared: _declared, sharedMappings: _mappings, ...fields } = declared;
  return {
    ...fields,
    shared,
    sharedMappings: mappingTable(io, mappingPackages, workspaceRoot),
    mappingPackages,
  };
}

function normalizeRunOptions(
  options: NFAdapterOptions,
  { workspaceRoot, tsConfig }: RunPaths,
  config: UnresolvedFederationConfig
): NormalizedFederationOptions {
  const { cacheRoot: _cacheRoot, navigator: _navigator, analysis: _analysis, ...rest } = options;
  return {
    ...rest,
    workspaceRoot,
    ...(tsConfig && { tsConfig }),
    entryPoints: options.entryPoints ?? Object.values(config.exposes ?? {}).map(e => e.file),
  };
}

async function pruneToReached(
  deps: NormalizeDeps,
  options: NFAdapterOptions,
  { workspaceRoot }: RunPaths,
  selected: UnresolvedFederationConfig,
  externals: string[],
  providerOptions: ProviderOptions,
  federationCache: FederationCache
): Promise<UnresolvedFederationConfig> {
  resolveEntryPoints(deps.io, workspaceRoot, options.entryPoints ?? []);
  const lookup = mappingEntryOf(selected.mappingPackages);
  const withoutExternals = dropExternalDeclarations(externals);
  // Every set of mapping names drops what externals cover before anything reads it: the table,
  // the listing and each round's reached names.
  const config = withoutExternals(selected);
  if (Object.keys(config.shared).length === 0 && Object.keys(config.sharedMappings).length === 0) {
    logger.debug('Nothing is shared, skipping the walk.');
    return config;
  }
  const listed = withoutExternals({
    ...config,
    sharedMappings: listedMappings(config.mappingPackages, lookup, {
      io: deps.io,
      workspaceRoot,
    }),
  }).sharedMappings;

  // Opened only here, so a build that shares nothing passes none.
  const navigator = await requireProvider(
    options,
    'navigator',
    'Walking imports to find what is published'
  )(providerOptions);
  federationCache.navigator = navigator;
  const publish = (reached: ImportToPath) =>
    publishedMappings(
      withoutExternals({ ...config, sharedMappings: reached }).sharedMappings,
      listed,
      lookup
    );
  const walked = walk(
    { io: deps.io, repo: deps.repo, navigator },
    { ...config, workspaceRoot, entryPoints: options.entryPoints ?? [], externals, lookup },
    publish
  );
  const published = publishedPackages(walked, config.shared, {
    repo: deps.repo,
    externals,
    platform: config.platform,
  });
  federationCache.unpublished = published.unpublished;
  const sharedMappings = publish(walked.mappings);
  warnOnPublishedMappings(config.sharedMappings, sharedMappings, walked.mappingImports, externals);
  // Only a published mapping takes its name from shared; see docs/architecture/shared-mappings.md.
  return {
    ...config,
    shared: dropMappedShared(published.shared, Object.keys(sharedMappings), lookup),
    sharedMappings,
  };
}

// The mapping import resolver needs it, beside the navigator the walk opened.
async function attachAnalysis(
  options: NFAdapterOptions,
  providerOptions: ProviderOptions,
  federationCache: FederationCache,
  config: UnresolvedFederationConfig
): Promise<void> {
  if (Object.keys(config.sharedMappings).length === 0) return;
  federationCache.analysis = await requireProvider(
    options,
    'analysis',
    'Publishing a shared mapping'
  )(providerOptions);
}

function finishMappings(
  io: FileReaderPort,
  config: UnresolvedFederationConfig,
  workspaceRoot: string
): NormalizedFederationConfig {
  const { mappingPackages, ...unresolved } = config;
  const lookup = mappingEntryOf(mappingPackages);
  // What survived the walk is what remoteEntry.json will advertise.
  assertMappingNames(Object.keys(config.sharedMappings));
  assertOneSpecifierPerFile(config.sharedMappings, workspaceRoot);

  const packages = groupMappingPackages(config.sharedMappings, lookup, config.shareScope);
  return {
    ...unresolved,
    sharedMappings: versionMappingPackages(
      io,
      packages,
      workspaceRoot,
      name => lookup(Object.keys(packages[name]!.entryPoints)[0]!)!.packageKey
    ),
  };
}

// Core deletes `<cacheRoot>/<name>` when its version changes; at or above the workspace root that
// folder can be a source folder. See docs/architecture/shared-cache.md.
function resolveCacheRoot(
  io: FileReaderPort,
  workspaceRoot: string,
  cacheRoot = getDefaultCachePath(workspaceRoot)
) {
  const root = toDiskCaseCore(io, path.resolve(workspaceRoot, cacheRoot));
  if (isUnderDir(workspaceRoot, root)) {
    throw new Error(
      `cacheRoot '${cacheRoot}' is the workspace root or a folder above it. Core deletes ` +
        `<cacheRoot>/<name> when its version changes, and here that can be a source folder; ` +
        `use a folder inside the workspace, such as node_modules/.cache/native-federation.`
    );
  }
  return root;
}

// A config another core copy's withNativeFederation built (a 4.x install, another prerelease)
// has another shape; reading it would fail somewhere far from the cause. Within 5.x the format
// stays: a field a later minor adds is optional on the declared config and defaulted in normalize.
function assertDeclaredByThisCore(fullConfigPath: string, declared: { $version?: unknown }): void {
  if (declared.$version === DECLARED_CONFIG_VERSION) return;
  const found =
    typeof declared.$version === 'string' ? `format '${declared.$version}'` : 'no format version';
  throw new Error(
    `${fullConfigPath} has ${found}, and this core reads '${DECLARED_CONFIG_VERSION}'. Another ` +
      'core copy behind @softarc/native-federation/config is the likely cause, such as an import ' +
      'that resolves to a 4.x install or another 5.0.0 prerelease.'
  );
}
