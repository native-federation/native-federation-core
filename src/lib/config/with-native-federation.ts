import { declareSharedMappings } from './declared-mappings.js';
import { fromPackageJson } from './share-utils.js';
import type {
  DeclaredFederationConfig,
  ExposeEntry,
  FederationConfig,
  NormalizedSharedMappingConfigs,
  SharedMappingConfigs,
} from '../domain/config/federation-config.contract.js';
import { isInSkipList, prepareSkipList } from './default-skip-list.js';
import { normalizeMappingConfig } from './mapping-utils.js';
import {
  assertMappingPackagePrefixes,
  assertNoConfigUnderMappingPackage,
} from './validate-mappings.js';
import { type PreparedSkipList } from '../domain/config/skip-list.contract.js';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import type {
  NormalizedDependencyConfig,
  NormalizedSharedDependenciesConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import { logger } from '../utils/logger.js';
import { alignToPackages, warnIgnoredPackageConfig } from './package-config.js';
import {
  inferPackageFromSecondary,
  normalizePackageName,
  sharedBundleOf,
} from '../utils/normalize.js';
import { CHUNK_FILE_PREFIX, CHUNK_PREFIX } from '../domain/core/chunk.js';

// Bumped by every change to the declared config's shape; normalize reads only this one.
export const DECLARED_CONFIG_VERSION = 'v5-next.2';

export function withNativeFederation(config: FederationConfig): DeclaredFederationConfig {
  const skip = prepareSkipList(config.skip ?? []);

  const chunks = config.chunks ?? true;
  const mappingVersion = config.features?.mappingVersion ?? true;

  const { selection, configs, packages } = declareSharedMappings(
    fromBuilder(config.sharedMappings)
  );
  const prefixes = Object.keys(packages);
  assertMappingPackagePrefixes(prefixes);
  assertNoConfigUnderMappingPackage(
    Object.keys(configs).filter(pattern => Object.keys(configs[pattern]!).length > 0),
    prefixes
  );

  const normalized: DeclaredFederationConfig = {
    $version: DECLARED_CONFIG_VERSION,
    name: config.name ?? '',
    exposes: normalizeExposes(config.exposes),
    shared: normalizeShared(config, skip, chunks),
    sharedMappings: selection,
    sharedMappingsConfig: normalizeMappingConfigs(configs, mappingVersion),
    chunks,
    chunkNames: {
      importPrefix: config.chunkNames?.importPrefix ?? CHUNK_PREFIX,
      filePrefix: config.chunkNames?.filePrefix ?? CHUNK_FILE_PREFIX,
    },
    skip,
    externals: config.externals ?? [],
    features: {
      mappingVersion,
      ignoreUnusedDeps: config.features?.ignoreUnusedDeps ?? true,
      denseChunking: true,
      denseExternals: true,
      integrityHashes: config.features?.integrityHashes ?? false,
      strictImports: config.features?.strictImports ?? true,
    },
    ...(config.shareScope && { shareScope: config.shareScope }),
    ...(config.platform && { platform: config.platform }),
    ...(prefixes.length > 0 && {
      sharedMappingPackages: normalizeMappingConfigs(packages, mappingVersion),
    }),
  };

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
): NormalizedSharedDependenciesConfig {
  const shared =
    fromBuilder<SharedDependenciesConfig>(config.shared) ??
    fromBuilder<NormalizedSharedDependenciesConfig>(
      fromPackageJson({
        singleton: true,
        strictVersion: true,
        requiredVersion: 'auto',
        platform: 'browser',
      }) as ConfigBuilder<NormalizedSharedDependenciesConfig>
    )!;

  const kept = Object.fromEntries(
    Object.entries(shared)
      .map(([key, cfg]) => [key.replace(/\\/g, '/'), cfg] as const)
      .filter(([key]) => !isInSkipList(key, skip))
  );
  const { configs, ignored } = alignToPackages(kept, inferPackageFromSecondary);
  warnIgnoredPackageConfig(ignored);

  const ignoredChunks: string[] = [];

  const result = Object.keys(configs).reduce<NormalizedSharedDependenciesConfig>((acc, key) => {
    const sharedConfig = configs[key]!;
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

    const normalizedConfig: NormalizedDependencyConfig = {
      requiredVersion: sharedConfig.requiredVersion ?? 'auto',
      singleton: sharedConfig.singleton ?? false,
      strictVersion: sharedConfig.strictVersion ?? false,
      version: sharedConfig.version,
      ...(ownChunks !== undefined && { chunks: ownChunks }),
      includeSecondaries:
        typeof sharedConfig.includeSecondaries === 'object'
          ? !!sharedConfig.includeSecondaries.keepAll
          : sharedConfig.includeSecondaries,
      packageInfo: sharedConfig.packageInfo as NormalizedDependencyConfig['packageInfo'],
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

  warnIgnoredChunks(ignoredChunks, chunks);
  warnChunksConflicts(result);

  return result;
}

// Secondaries inherit their package's config, so one setting is reported once per package.
function warnIgnoredChunks(keys: string[], chunks: boolean): void {
  if (keys.length === 0) return;
  const packages = [...new Set(keys.map(inferPackageFromSecondary))];
  logger.warn(
    `Shared externals ${listed(packages)} set chunks: ${!chunks}, but ` +
      `in the shared bundle they are built with the global chunks: ` +
      `${chunks}. Remove chunks, or give the external a bundle of its own with build: ` +
      `'separate', 'package' or 'pool'.`
  );
}

const listed = (packages: string[]) => packages.map(p => `'${p}'`).join(', ');

// Checked here rather than in the planner, which runs again on every watch rebuild. A package's
// entry points share one chunks setting, so only packages of one pool can disagree.
function warnChunksConflicts(shared: NormalizedSharedDependenciesConfig): void {
  const bundles = new Map<string, Record<string, Set<string>>>();
  for (const [key, cfg] of Object.entries(shared)) {
    if (cfg.chunks === undefined) continue;
    const { bundleName } = sharedBundleOf(key, cfg);
    const votes = bundles.get(bundleName) ?? {};
    (votes[String(cfg.chunks)] ??= new Set()).add(inferPackageFromSecondary(key));
    bundles.set(bundleName, votes);
  }

  for (const [bundleName, votes] of bundles) {
    if (Object.keys(votes).length < 2) continue;
    logger.warn(
      `Shared packages ${listed([...votes['true']!])} (chunks: true) and ` +
        `${listed([...votes['false']!])} (chunks: false) are built in one bundle, ` +
        `'${bundleName}', which can only take one chunks setting, so the first one listed in ` +
        `shared wins. Set the same value on all of them.`
    );
  }
}

const MAPPING_BUILDS = new Set([undefined, 'separate', 'package']);

function normalizeMappingConfigs(
  configs: SharedMappingConfigs,
  mappingVersion: boolean
): NormalizedSharedMappingConfigs {
  return Object.entries(configs).reduce(
    (acc, [pattern, cfg]) => {
      if (!MAPPING_BUILDS.has(cfg.build)) {
        throw new Error(
          `Mapping '${pattern}' sets build: '${cfg.build}'; a mapping takes 'separate' or 'package'. ` +
            `To bundle and publish a library's entry points as one package, declare it with ` +
            `mappingsFromWorkspace().package('<library>').`
        );
      }

      acc[pattern] = normalizeMappingConfig(cfg, mappingVersion);
      return acc;
    },
    Object.create(null) as NormalizedSharedMappingConfigs
  );
}
