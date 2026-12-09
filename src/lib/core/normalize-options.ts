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
import { pruneMappings } from '../config/remove-unused-deps.js';
import { publishedPackages } from '../config/discovery/published-packages.js';
import { versionMappingPackages } from '../config/mapping-version.js';
import { listedMappings, warnUnlistedWildcards } from '../config/expand-mappings.js';
import { publishedMappings } from '../config/discovery/published-mappings.js';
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
import {
  getUsedDependenciesFactoryCore,
  resolveEntryPoints,
} from '../config/get-used-dependencies.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { logger } from '../utils/logger.js';
import { normalizePackageName } from '../utils/normalize.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { assertNoImportPrefixCollision, assertValidChunkNames } from './chunk-names.js';
import { isUnderDir } from '../utils/path-patterns.js';
import { findAliasFileCore, resolveTsConfigCore } from '../config/project-paths.js';
import { requireProvider } from '../utils/require-provider.js';
import type {
  ImportEdge,
  ModuleNavigator,
  ProviderContext,
} from '../domain/core/providers.contract.js';
import { resolveModuleFile } from '../utils/module-file.js';
import type { FederationCache } from '../domain/core/federation-cache.contract.js';
import type {
  NormalizedSharedDependenciesConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import { DECLARED_CONFIG_VERSION } from '../config/with-native-federation.js';
import { dropExternalDeclarations } from '../config/drop-external-declarations.js';
import { readShared, resolveSharedConfig } from '../config/resolve-shared.js';

type ConfigLoader = (fullConfigPath: string) => Promise<DeclaredFederationConfig | undefined>;

const defaultConfigLoader: ConfigLoader = async fullConfigPath =>
  (await import(pathToFileURL(fullConfigPath).href))?.default;

interface NormalizeFederationDeps {
  io: FileReaderPort & GlobPort;
  loadConfig: ConfigLoader;
  repo?: PackageJsonRepository;
}

export async function normalizeFederationOptions(
  options: NFAdapterOptions,
  adapter?: Pick<NFBuildAdapter, 'externals'>
): Promise<{
  config: NormalizedFederationConfig;
  options: NormalizedFederationOptions;
}> {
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
): Promise<{
  config: NormalizedFederationConfig;
  options: NormalizedFederationOptions;
}> {
  // A fresh repository per normalize: its package.json cache would hide an edit in watch mode.
  const deps: NormalizeDeps = {
    ...given,
    repo: given.repo ?? createPackageJsonRepository(given.io),
  };
  const paths = resolveRunPaths(deps.io, options);
  const { declared: loaded, cacheFolder } = await loadDeclaredConfig(deps, paths);
  const declared = await fromBuilders(loaded, { workspaceRoot: paths.workspaceRoot });
  const providers = createProviderOpener(deps.io, options, paths, declared);
  // A new list leaves the user's array untouched; the Set stops a second normalize adding twice.
  const externals = [...new Set([...declared.externals, ...(adapter?.externals ?? [])])];
  const shared = resolveSharedConfig(deps, declared, paths.workspaceRoot, externals);
  const selected = selectMappings(deps.io, declared, shared, paths.workspaceRoot);
  const normalizedOptions = createNormalizedOptions(deps.io, options, paths, selected, cacheFolder);

  const config = await pruneToReached(
    deps,
    options,
    paths,
    selected,
    externals,
    providers,
    normalizedOptions.federationCache
  );
  await attachProviders(options, providers, normalizedOptions.federationCache, config);

  const resolved = finishMappings(deps.io, config, paths.workspaceRoot);
  // After expansion, which can turn a broad key such as `@*` into a name under the prefix; before
  // the adapter's externals merge, so a collision names where the name came from.
  assertNoImportPrefixCollision(resolved, adapter?.externals ?? []);
  if (!adapter?.externals?.length) return { config: resolved, options: normalizedOptions };
  return { config: { ...resolved, externals }, options: normalizedOptions };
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
    throw new Error('Expected ' + fullConfigPath);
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
  assertValidChunkNames(declared.chunkNames);
  return { declared, cacheFolder };
}

// The declared config with the value each builder's get() resolves to.
type ReadFederationConfig = Omit<DeclaredFederationConfig, 'shared' | 'sharedMappings'> & {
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
    shared: await readShared(declared.shared, context),
    sharedMappings: await readMappings(declared.sharedMappings, context),
  };
}

interface ProviderOpener {
  context: ProviderContext;
  openNavigator(why: string): Promise<ModuleNavigator>;
  openedNavigator(): Promise<ModuleNavigator> | undefined;
}

function createProviderOpener(
  io: FileReaderPort,
  options: NFAdapterOptions,
  { workspaceRoot, tsConfig }: RunPaths,
  declared: ReadFederationConfig
): ProviderOpener {
  const context: ProviderContext = {
    workspaceRoot,
    aliasSource: tsConfig ?? findAliasFileCore(io, workspaceRoot),
    tsConfig,
    platform: declared.platform ?? 'browser',
  };
  // Opened at its first use and at most once, so a build that needs none passes none.
  let navigator: Promise<ModuleNavigator> | undefined;
  return {
    context,
    openNavigator: why => (navigator ??= requireProvider(options, 'navigator', why)(context)),
    openedNavigator: () => navigator,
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
  const { $version: _version, shared: _declared, sharedMappings: _mappings, ...fields } = declared;
  return {
    ...fields,
    shared,
    sharedMappings: mappingTable(io, mappingPackages, workspaceRoot),
    mappingPackages,
  };
}

function createNormalizedOptions(
  io: FileReaderPort,
  options: NFAdapterOptions,
  { workspaceRoot, tsConfig }: RunPaths,
  config: UnresolvedFederationConfig,
  cacheFolder: string
): NormalizedFederationOptions {
  const { cacheRoot, navigator: _navigator, analysis: _analysis, ...rest } = options;
  // A new cache per call, so the first build after an init is a full one.
  const federationCache = createFederationCache(
    path.join(resolveCacheRoot(io, workspaceRoot, cacheRoot), cacheFolder)
  );

  return {
    ...rest,
    workspaceRoot,
    ...(tsConfig && { tsConfig }),
    entryPoints: options.entryPoints ?? Object.values(config.exposes ?? {}).map(e => e.file),
    federationCache,
  };
}

async function pruneToReached(
  deps: NormalizeDeps,
  options: NFAdapterOptions,
  { workspaceRoot }: RunPaths,
  selected: UnresolvedFederationConfig,
  externals: string[],
  { openNavigator }: ProviderOpener,
  federationCache: FederationCache
): Promise<UnresolvedFederationConfig> {
  resolveEntryPoints(deps.io, workspaceRoot, options.entryPoints ?? []);
  const withoutExternals = dropExternalDeclarations(externals);
  let config = withoutExternals(selected);
  const nothingShared =
    Object.keys(config.shared).length === 0 && Object.keys(config.sharedMappings).length === 0;
  const lookup = mappingEntryOf(config.mappingPackages);
  const listed = nothingShared
    ? {}
    : withoutExternals({
        ...config,
        sharedMappings: listedMappings(config.sharedMappings, config.mappingPackages, lookup, {
          io: deps.io,
          workspaceRoot,
        }),
      }).sharedMappings;

  if (nothingShared) {
    logger.debug('Nothing is shared, skipping the used dependency scan.');
  } else if (config.features.ignoreUnusedDeps) {
    const getUsedDeps = getUsedDependenciesFactoryCore(
      {
        io: deps.io,
        repo: deps.repo,
        navigator: await openNavigator('Pruning unused shared dependencies'),
      },
      workspaceRoot,
      options.entryPoints ?? [],
      externals
    );
    // Every published entry seeds the walk, so what one published unreached imports is reached;
    // each round walks only the files the last one published.
    const walked = new Map<string, readonly ImportEdge[]>();
    const roots: string[] = [];
    const freshRoots = (mappings: ImportToPath) =>
      Object.values(mappings)
        .map(file => resolveModuleFile(deps.io, file))
        .filter((file): file is string => !!file && !walked.has(file) && !roots.includes(file));
    roots.push(...freshRoots(publishedMappings({}, listed, lookup)));
    let used = getUsedDeps(config, roots, walked);
    let mappings = publishedMappings(used.internal, listed, lookup);
    for (let fresh = freshRoots(mappings); fresh.length > 0; fresh = freshRoots(mappings)) {
      roots.push(...fresh);
      used = getUsedDeps(config, roots, walked);
      mappings = publishedMappings(used.internal, listed, lookup);
    }
    const published = publishedPackages(
      { reached: used.external, importers: used.importers ?? new Map() },
      config.shared,
      { repo: deps.repo, externals }
    );
    federationCache.unpublished = published.unpublished;
    config = pruneMappings(used, { ...config, shared: published.shared }, mappings);
    logger.info('Removed unused dependencies.');
  } else {
    warnUnlistedWildcards(config.mappingPackages);
    // Nothing is walked, so every listed entry counts as reached.
    config.sharedMappings = publishedMappings(listed, listed, lookup);
  }
  // Expansion can name a mapping an external matches.
  return withoutExternals(config);
}

// The mapping import resolver needs both, also when no walk opened the navigator.
async function attachProviders(
  options: NFAdapterOptions,
  { context, openNavigator, openedNavigator }: ProviderOpener,
  federationCache: FederationCache,
  config: UnresolvedFederationConfig
): Promise<void> {
  if (Object.keys(config.sharedMappings).length > 0) {
    federationCache.analysis = await requireProvider(
      options,
      'analysis',
      'Publishing a shared mapping'
    )(context);
    await openNavigator('Publishing a shared mapping');
  }
  const navigator = openedNavigator();
  if (navigator) federationCache.navigator = await navigator;
}

function finishMappings(
  io: FileReaderPort,
  config: UnresolvedFederationConfig,
  workspaceRoot: string
): NormalizedFederationConfig {
  const { mappingPackages, ...unresolved } = config;
  const lookup = mappingEntryOf(mappingPackages);
  const published = config.sharedMappings;
  // Whatever survived either branch is what remoteEntry.json will advertise.
  assertMappingNames(Object.keys(published));
  assertOneSpecifierPerFile(published, workspaceRoot);

  const packages = groupMappingPackages(published, lookup);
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
// has another shape; reading it would fail somewhere far from the cause.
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
