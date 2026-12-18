import { getRawMappedPaths } from './mapped-paths.js';
import { fromPackageJson } from './share-utils.js';
import { findMappingsTsConfig, readProjectVersion } from './project-paths.js';
import type {
  ExposeEntry,
  FederationConfig,
  NormalizedFederationConfig,
  NormalizedSharedMappingConfigs,
  SharedMappingConfigs,
} from '../domain/config/federation-config.contract.js';
import { isInSkipList, prepareSkipList } from './default-skip-list.js';
import { normalizeMappingConfig, withoutSkippedMappings } from './mapping-utils.js';
import {
  assertMappingPackagePrefixes,
  assertNoConfigUnderMappingPackage,
  warnUnmatchedMappingPackages,
  warnUnmatchedMappingPatterns,
} from './validate-mappings.js';
import { type PreparedSkipList } from '../domain/config/skip-list.contract.js';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import type {
  NormalizedExternalConfig,
  NormalizedSharedExternalsConfig,
  SharedExternalsConfig,
} from '../domain/config/external-config.contract.js';
import { logger } from '../utils/logger.js';
import {
  inferPackageFromSecondary,
  normalizePackageName,
  sharedBundleOf,
} from '../utils/normalize.js';

export function withNativeFederation(config: FederationConfig): NormalizedFederationConfig {
  const skip = prepareSkipList(config.skip ?? []);

  const chunks = config.chunks ?? true;
  const mappingVersion = config.features?.mappingVersion ?? true;

  const tsConfigPath = findMappingsTsConfig();
  const { paths, configs, keys, patterns, packages } = getRawMappedPaths(
    tsConfigPath,
    fromBuilder(config.sharedMappings)
  );
  const prefixes = Object.keys(packages);
  assertMappingPackagePrefixes(prefixes);
  assertNoConfigUnderMappingPackage(
    Object.keys(configs).filter(pattern => Object.keys(configs[pattern]!).length > 0),
    prefixes
  );
  warnUnmatchedMappingPackages(prefixes, keys);
  warnUnmatchedMappingPatterns(patterns, keys, tsConfigPath);

  const version = config.version === 'auto' ? readProjectVersion() : config.version;

  const normalized: NormalizedFederationConfig = {
    $type: 'classic',
    name: config.name ?? '',
    exposes: normalizeExposes(config.exposes),
    shared: normalizeShared(config, skip, chunks),
    sharedMappings: withoutSkippedMappings(paths, skip),
    sharedMappingsConfig: normalizeMappingConfigs(configs, mappingVersion),
    chunks,
    skip,
    externals: config.externals ?? [],
    features: {
      mappingVersion,
      ignoreUnusedDeps: config.features?.ignoreUnusedDeps ?? true,
      denseChunking: config.features?.denseChunking ?? false,
      denseExternals: config.features?.denseExternals ?? false,
      integrityHashes: config.features?.integrityHashes ?? false,
      synthesizeCjsExports: config.features?.synthesizeCjsExports ?? true,
      strictImports: config.features?.strictImports ?? false,
    },
    ...(version && { version }),
    ...(config.shareScope && { shareScope: config.shareScope }),
    ...(config.platform && { platform: config.platform }),
    ...(prefixes.length > 0 && {
      sharedMappingPackages: normalizeMappingConfigs(packages, mappingVersion),
    }),
  };

  warnPreloadWithoutDenseChunking(normalized);
  return normalized;
}

// A shared config may legitimately contain a package named `get`, but its value is an object.
function fromBuilder<T>(value: T | ConfigBuilder<T> | undefined): T | undefined {
  return typeof (value as ConfigBuilder<T> | undefined)?.get === 'function'
    ? (value as ConfigBuilder<T>).get()
    : (value as T | undefined);
}

function normalizeExposes(exposes: FederationConfig['exposes']): Record<string, ExposeEntry> {
  if (!exposes) return {};
  return Object.fromEntries(
    Object.entries(exposes).map(([key, value]) => [
      key,
      typeof value === 'string' ? { file: value } : value,
    ])
  );
}

function normalizeShared(
  config: FederationConfig,
  skip: PreparedSkipList,
  chunks: boolean
): NormalizedSharedExternalsConfig {
  let result: NormalizedSharedExternalsConfig = {};

  const shared =
    fromBuilder<SharedExternalsConfig>(config.shared) ??
    fromBuilder<NormalizedSharedExternalsConfig>(
      fromPackageJson({
        singleton: true,
        strictVersion: true,
        requiredVersion: 'auto',
        platform: 'browser',
      }) as ConfigBuilder<NormalizedSharedExternalsConfig>
    )!;

  const ignoredChunks: string[] = [];

  result = Object.keys(shared).reduce<NormalizedSharedExternalsConfig>((acc, cur) => {
    const key = cur.replace(/\\/g, '/');
    const sharedConfig = shared[cur]!;
    const build = sharedConfig.build ?? 'default';
    if (build === 'pool' && !normalizePackageName(sharedConfig.pool ?? '')) {
      throw new Error(
        `Shared external '${key}' sets build: 'pool' without a pool. Add pool: '<name>' to build ` +
          `it with the other packages of that pool, or use build: 'package'.`
      );
    }

    // Without a bundle of its own, an external is built with the global `chunks`.
    const ownChunks = build === 'default' ? undefined : sharedConfig.chunks;
    if (
      build === 'default' &&
      sharedConfig.chunks !== undefined &&
      sharedConfig.chunks !== chunks
    ) {
      ignoredChunks.push(key);
    }

    const normalizedConfig: NormalizedExternalConfig = {
      requiredVersion: sharedConfig.requiredVersion ?? 'auto',
      singleton: sharedConfig.singleton ?? false,
      strictVersion: sharedConfig.strictVersion ?? false,
      version: sharedConfig.version,
      ...(ownChunks !== undefined && { chunks: ownChunks }),
      includeSecondaries:
        typeof sharedConfig.includeSecondaries === 'object'
          ? !!sharedConfig.includeSecondaries.keepAll
          : sharedConfig.includeSecondaries,
      packageInfo: sharedConfig.packageInfo as NormalizedExternalConfig['packageInfo'],
      platform: sharedConfig.platform ?? config.platform ?? 'browser',
      build,
      ...(sharedConfig.shareScope && { shareScope: sharedConfig.shareScope }),
      ...(sharedConfig.pool && { pool: sharedConfig.pool }),
      ...(sharedConfig.preload && { preload: true as const }),
    };
    return {
      ...acc,
      [key]: normalizedConfig,
    };
  }, {});

  result = Object.keys(result)
    .filter(key => !isInSkipList(key, skip))
    .reduce((acc, cur) => ({ ...acc, [cur]: result[cur] }), {});

  warnIgnoredChunks(
    ignoredChunks.filter(key => key in result),
    chunks
  );
  warnChunksConflicts(result);
  result = withPackagePreload(result);
  warnPreloadInSharedBundle(result);

  return result;
}

const preloadedPackages = (shared: NormalizedSharedExternalsConfig) => [
  ...new Set(
    Object.entries(shared)
      .filter(([, cfg]) => cfg.preload)
      .map(([key]) => inferPackageFromSecondary(key))
  ),
];

const listed = (packages: string[]) => packages.map(p => `'${p}'`).join(', ');

// A package publishes one record, and densifying splits one whose entry points disagree on preload.
function withPackagePreload(
  shared: NormalizedSharedExternalsConfig
): NormalizedSharedExternalsConfig {
  const packages = new Set(preloadedPackages(shared));
  if (packages.size === 0) return shared;
  return Object.fromEntries(
    Object.entries(shared).map(([key, cfg]) => [
      key,
      packages.has(inferPackageFromSecondary(key)) ? { ...cfg, preload: true as const } : cfg,
    ])
  );
}

// The runtime preloads every chunk of the bundle a preload package is built in.
function warnPreloadInSharedBundle(shared: NormalizedSharedExternalsConfig): void {
  // Keys, not packages: an entry point inherits preload but keeps its own build.
  const keys = Object.entries(shared)
    .filter(([, cfg]) => cfg.preload && (cfg.build === 'default' || cfg.build === 'pool'))
    .map(([key]) => key);
  if (keys.length === 0) return;
  logger.warn(
    `Shared externals ${listed(keys)} set preload, but are built in a bundle with other ` +
      `packages (the combined shared bundle or a pool), so the runtime preloads the chunks of ` +
      `every package in it. Give them a bundle of their own with build: 'package'.`
  );
}

// Without dense chunking, remoteEntry.json lists no chunks per bundle for the runtime to preload.
function warnPreloadWithoutDenseChunking(normalized: NormalizedFederationConfig): void {
  if (normalized.features.denseChunking) return;
  const packages = preloadedPackages(normalized.shared);
  if (packages.length === 0) return;
  logger.warn(
    `Shared externals ${listed(packages)} set preload, but without features.denseChunking the ` +
      `runtime preloads only their entry files, not their chunks. Enable features.denseChunking ` +
      `to preload those too.`
  );
}

// Secondaries inherit their package's config, so one setting is reported once per package.
function warnIgnoredChunks(keys: string[], chunks: boolean): void {
  if (keys.length === 0) return;
  const packages = [...new Set(keys.map(inferPackageFromSecondary))];
  logger.warn(
    `Shared externals ${packages.map(p => `'${p}'`).join(', ')} set chunks: ${!chunks}, but ` +
      `in the shared bundle they are built with the global chunks: ` +
      `${chunks}. Remove chunks, or give the external a bundle of its own with build: ` +
      `'separate', 'package' or 'pool'.`
  );
}

// Checked here rather than in the planner, which runs again on every watch rebuild.
function warnChunksConflicts(shared: NormalizedSharedExternalsConfig): void {
  const bundles = new Map<string, Record<string, string[]>>();
  for (const [key, cfg] of Object.entries(shared)) {
    if (cfg.chunks === undefined) continue;
    const { bundleName } = sharedBundleOf(key, cfg);
    const votes = bundles.get(bundleName) ?? {};
    (votes[String(cfg.chunks)] ??= []).push(key);
    bundles.set(bundleName, votes);
  }

  for (const [bundleName, votes] of bundles) {
    if (Object.keys(votes).length < 2) continue;
    const list = (keys: string[]) => keys.map(k => `'${k}'`).join(', ');
    logger.warn(
      `Shared externals ${list(votes['true']!)} (chunks: true) and ${list(votes['false']!)} ` +
        `(chunks: false) are built in one bundle, '${bundleName}', which can only take one ` +
        `chunks setting, so the first one listed in shared wins. Set the same value on all of them.`
    );
  }
}

const MAPPING_BUILDS = new Set([undefined, 'separate', 'package']);

function normalizeMappingConfigs(
  configs: SharedMappingConfigs,
  mappingVersion: boolean
): NormalizedSharedMappingConfigs {
  return Object.entries(configs).reduce((acc, [pattern, cfg]) => {
    if (!MAPPING_BUILDS.has(cfg.build)) {
      throw new Error(
        `Mapping '${pattern}' sets build: '${cfg.build}'; a mapping takes 'separate' or 'package'. ` +
          `To bundle and publish a library's entry points as one package, declare it with ` +
          `mappingsFromWorkspace().package('<library>').`
      );
    }

    acc[pattern] = normalizeMappingConfig(cfg, mappingVersion);
    return acc;
  }, Object.create(null) as NormalizedSharedMappingConfigs);
}
