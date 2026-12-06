import type {
  DeclaredFederationConfig,
  NormalizedFederationConfig,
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
import { removeUnusedDeps } from '../config/remove-unused-deps.js';
import { resolveMappingPackages } from '../config/mapping-utils.js';
import { expandOrDropWildcards } from '../config/expand-mappings.js';
import {
  assertBarrelMappings,
  warnNonNpmMappingNames,
  warnSharedEntryPoints,
} from '../config/validate-mappings.js';
import type { NFBuildAdapter } from '../domain/core/build-adapter.contract.js';
import { createFederationCache } from './cache/federation-cache.js';
import { getDefaultCachePath } from './cache/cache-persistence.js';
import { getUsedDependenciesFactoryCore } from '../config/get-used-dependencies.js';
import { sharedPackageJsonRepository } from '../utils/package/package-info.js';
import { logger } from '../utils/logger.js';
import { normalizePackageName } from '../utils/normalize.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { loadWithConfigContext } from '../config/configuration-context.js';
import { assertNoImportPrefixCollision, assertValidChunkNames } from './chunk-names.js';
import { isUnderDir } from '../utils/path-patterns.js';
import { findAliasFileCore, resolveTsConfigCore } from '../config/project-paths.js';
import { resolveSharedMappingsCore } from '../config/mapped-paths.js';
import { requireProvider } from '../utils/require-provider.js';
import type { ModuleNavigator, ProviderContext } from '../domain/core/providers.contract.js';
import { DECLARED_CONFIG_VERSION } from '../config/with-native-federation.js';
import { dropExternalDeclarations } from '../config/drop-external-declarations.js';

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
  deps: NormalizeFederationDeps,
  options: NFAdapterOptions,
  adapter?: Pick<NFBuildAdapter, 'externals'>
): Promise<{
  config: NormalizedFederationConfig;
  options: NormalizedFederationOptions;
}> {
  const workspaceRoot = toDiskCaseCore(deps.io, path.resolve(options.workspaceRoot));
  const packageJson =
    options.packageJson &&
    toDiskCaseCore(deps.io, path.resolve(workspaceRoot, options.packageJson));
  const tsConfig = options.tsConfig
    ? resolveTsConfigCore(deps.io, workspaceRoot, options.tsConfig)
    : null;

  const fullConfigPath = path.join(workspaceRoot, options.federationConfig);

  if (!deps.io.exists(fullConfigPath)) {
    throw new Error('Expected ' + fullConfigPath);
  }

  const declared = await loadWithConfigContext(
    { workspaceRoot, packageJson },
    () => deps.loadConfig(fullConfigPath),
    deps.io
  );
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

  const aliasSource = tsConfig ?? findAliasFileCore(deps.io, workspaceRoot);
  const context: ProviderContext = {
    workspaceRoot,
    aliasSource,
    tsConfig,
    platform: declared.platform ?? 'browser',
  };
  // Opened at its first use and at most once, so a build that needs none passes none.
  let navigator: Promise<ModuleNavigator> | undefined;
  const openNavigator = (why: string) =>
    (navigator ??= requireProvider(options, 'navigator', why)(context));

  const aliases =
    aliasSource && declared.sharedMappings.patterns?.length !== 0
      ? (await openNavigator(`Reading the tsconfig paths of ${aliasSource}`)).aliases()
      : {};
  // A new object: the loaded config is the config module's cached default export.
  const { $version: _version, ...fields } = declared;
  let config: UnresolvedFederationConfig = {
    ...fields,
    sharedMappings: resolveSharedMappingsCore(deps.io, declared, aliases, aliasSource),
  };

  const { cacheRoot, navigator: _navigator, analysis: _analysis, ...rest } = options;
  // A new cache per call, so the first build after an init is a full one.
  const federationCache = createFederationCache(
    path.join(resolveCacheRoot(deps.io, workspaceRoot, cacheRoot), cacheFolder)
  );

  const normalizedOptions: NormalizedFederationOptions = {
    ...rest,
    workspaceRoot,
    ...(packageJson && { packageJson }),
    ...(tsConfig && { tsConfig }),
    entryPoints: options.entryPoints ?? Object.values(config.exposes ?? {}).map(e => e.file),
    federationCache,
  };

  // A new list leaves the user's array untouched; the Set stops a second normalize adding twice.
  const externals = [...new Set([...config.externals, ...(adapter?.externals ?? [])])];
  const withoutExternals = dropExternalDeclarations(externals);
  config = withoutExternals(config);
  const nothingShared =
    Object.keys(config.shared).length === 0 && Object.keys(config.sharedMappings).length === 0;

  if (nothingShared) {
    logger.debug('Nothing is shared, skipping the used dependency scan.');
  } else if (config.features.ignoreUnusedDeps) {
    const getUsedDeps = getUsedDependenciesFactoryCore(
      {
        io: deps.io,
        repo: deps.repo ?? sharedPackageJsonRepository,
        navigator: await openNavigator('Pruning unused shared dependencies'),
      },
      workspaceRoot,
      options.entryPoints ?? [],
      externals
    );
    config = removeUnusedDeps(getUsedDeps(config), config, {
      io: deps.io,
      workspaceRoot,
    });
    logger.info('Removed unused dependencies.');
    logger.debug(
      'Keep everything with "ignoreUnusedDeps: false" (wildcard (*) mappings then need globbing enabled separately with "includeSecondaries: {resolveGlob: true}" to be resolved), or one mapping with "includeSecondaries: {keepAll: true}". On a shared package that flag only keeps the secondaries of a package something still imports.'
    );
  } else {
    config.sharedMappings = expandOrDropWildcards(config, {
      io: deps.io,
      workspaceRoot,
    });
  }
  // Expansion can name a mapping an external matches.
  config = withoutExternals(config);

  if (Object.keys(config.sharedMappings).length > 0) {
    federationCache.analysis = await requireProvider(
      options,
      'analysis',
      'Publishing a shared mapping'
    )(context);
  }
  if (navigator) federationCache.navigator = await navigator;

  // Whatever survived either branch is what remoteEntry.json will advertise.
  const specifiers = Object.keys(config.sharedMappings);
  assertBarrelMappings(specifiers);
  warnNonNpmMappingNames(specifiers, Object.keys(config.sharedMappingPackages ?? {}));

  // By name: a spread gets no excess-property check, and the normalized config is hashed.
  const {
    sharedMappingsConfig: _configs,
    sharedMappingPackages: _packages,
    ...unresolved
  } = config;
  const resolved: NormalizedFederationConfig = {
    ...unresolved,
    sharedMappings: resolveMappingPackages(config.sharedMappings, config),
  };
  warnSharedEntryPoints(resolved.sharedMappings, workspaceRoot);
  // After expansion, which can turn a broad key such as `@*` into a name under the prefix; before
  // the adapter's externals merge, so a collision names where the name came from.
  assertNoImportPrefixCollision(resolved, adapter?.externals ?? []);
  if (!adapter?.externals?.length) return { config: resolved, options: normalizedOptions };
  return { config: { ...resolved, externals }, options: normalizedOptions };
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
