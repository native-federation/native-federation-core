import { declareSharedMappings } from './declared-mappings.js';
import type {
  DeclaredFederationConfig,
  ExposeEntry,
  FederationConfig,
  NormalizedSharedMappingConfigs,
  SharedMappingConfigs,
  SharedMappingEntry,
} from '../domain/config/federation-config.contract.js';
import { removedInV5 } from './migration-guide.js';
import { normalizeMappingConfig } from './mapping-utils.js';
import {
  assertMappingPackagePrefixes,
  assertNoConfigUnderMappingPackage,
} from './validate-mappings.js';
import type { WorkspaceMappingsBuilder } from '../domain/config/config-builders.contract.js';
import { CHUNK_FILE_PREFIX, CHUNK_PREFIX } from '../domain/core/chunk.js';

// Bumped by every change to the declared config's shape; normalize reads only this one.
export const DECLARED_CONFIG_VERSION = 'v5-next.3';

export function withNativeFederation(config: FederationConfig): DeclaredFederationConfig {
  assertNotPending(config.shared);
  if (Object.hasOwn(config, 'skip')) {
    throw removedInV5('Top-level skip', "each builder's .skip([...])", 'skip-list');
  }
  if (config.features && Object.hasOwn(config.features, 'mappingVersion')) {
    throw removedInV5(
      'features.mappingVersion',
      "a version in the library's package.json, or .patch([name], { version }); strictVersion: " +
        'false only relaxes the check',
      'shared-mappings'
    );
  }

  const chunks = config.chunks ?? true;

  const { selection, configs, packages } = declareSharedMappings(
    fromBuilder(config.sharedMappings)
  );
  const prefixes = Object.keys(packages);
  assertMappingPackagePrefixes(prefixes);
  assertNoConfigUnderMappingPackage(
    Object.keys(configs).filter(pattern => Object.keys(configs[pattern]!).length > 0),
    prefixes
  );

  // Kept as written: normalize calls a builder's get() when the build starts.
  const shared = config.shared;

  const normalized: DeclaredFederationConfig = {
    $version: DECLARED_CONFIG_VERSION,
    name: config.name ?? '',
    exposes: normalizeExposes(config.exposes),
    ...(shared && { shared }),
    sharedMappings: selection,
    sharedMappingsConfig: normalizeMappingConfigs(configs),
    chunks,
    chunkNames: {
      importPrefix: config.chunkNames?.importPrefix ?? CHUNK_PREFIX,
      filePrefix: config.chunkNames?.filePrefix ?? CHUNK_FILE_PREFIX,
    },
    externals: config.externals ?? [],
    features: {
      ignoreUnusedDeps: config.features?.ignoreUnusedDeps ?? true,
      integrityHashes: config.features?.integrityHashes ?? false,
      strictImports: config.features?.strictImports ?? true,
    },
    ...(config.shareScope && { shareScope: config.shareScope }),
    ...(config.platform && { platform: config.platform }),
    ...(prefixes.length > 0 && {
      sharedMappingPackages: normalizeMappingConfigs(packages),
    }),
  };

  return normalized;
}

// First, before anything here can throw: a Promise is what a get() called in the config returns,
// and handling its rejection keeps it from being reported as unhandled.
function assertNotPending(shared: unknown): void {
  if (typeof (shared as Partial<PromiseLike<unknown>> | undefined)?.then !== 'function') return;
  (shared as PromiseLike<unknown>).then(undefined, () => undefined);
  throw new Error(
    "'shared' is a Promise, such as what fromPackageJson(...).get() returns. Leave .get() out; " +
      'core calls it with the workspace root.'
  );
}

// `sharedMappings` holds data, never a function named `get`.
function fromBuilder(value: FederationConfig['sharedMappings']): SharedMappingEntry[] | undefined {
  return typeof (value as Partial<WorkspaceMappingsBuilder> | undefined)?.get === 'function'
    ? (value as WorkspaceMappingsBuilder).get()
    : (value as SharedMappingEntry[] | undefined);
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

const MAPPING_BUILDS = new Set([undefined, 'separate', 'package']);

function normalizeMappingConfigs(configs: SharedMappingConfigs): NormalizedSharedMappingConfigs {
  return Object.entries(configs).reduce(
    (acc, [pattern, cfg]) => {
      if (!MAPPING_BUILDS.has(cfg.build)) {
        throw new Error(
          `Mapping '${pattern}' sets build: '${cfg.build}'; a mapping takes 'separate' or 'package'. ` +
            `To bundle and publish a library's entry points as one package, declare it with ` +
            `mappingsFromWorkspace().package('<library>').`
        );
      }

      acc[pattern] = normalizeMappingConfig(cfg);
      return acc;
    },
    Object.create(null) as NormalizedSharedMappingConfigs
  );
}
