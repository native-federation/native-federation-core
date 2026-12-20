import type {
  DeclaredFederationConfig,
  ExposeConfig,
  FederationConfig,
} from '../domain/config/federation-config.contract.js';
import { removedInV5 } from './migration-guide.js';
import { DEFAULT_CHUNK_FILES } from '../domain/core/chunk.js';

// Changed only in a major (and by a prerelease that changes the shape); normalize reads only this
// one. Within 5.x a new field is optional on the declared config and normalize defaults it.
export const DECLARED_CONFIG_VERSION = 'v5-next.4';

/** Checks the config and fills its top-level defaults; builders in it are read at build start. */
export function withNativeFederation(config: FederationConfig): DeclaredFederationConfig {
  assertNotPending(config.shared, 'shared', 'fromPackageJson');
  assertNotPending(config.sharedMappings, 'sharedMappings', 'fromTsConfig');
  assertNotPending(config.version, 'version', 'versionFromPackageJson');
  if (config.version === 'auto') {
    throw removedInV5("version: 'auto'", 'version: versionFromPackageJson()', 'app-version');
  }
  if (Object.hasOwn(config, 'skip')) {
    throw removedInV5('Top-level skip', "each builder's .skip([...])", 'skip-list');
  }
  if (Object.hasOwn(config, 'chunks')) {
    throw removedInV5(
      'Top-level chunks',
      "chunks per package, fromPackageJson('package.json', { chunks }) or " +
        "fromTsConfig('tsconfig.json', { chunks }); the exposed modules always split",
      'chunks'
    );
  }
  if (config.features && Object.hasOwn(config.features, 'mappingVersion')) {
    throw removedInV5(
      'features.mappingVersion',
      "a version in the library's package.json, or .patch([name], { version }); strictVersion: " +
        'false only relaxes the check',
      'shared-mappings'
    );
  }
  if (config.features && Object.hasOwn(config.features, 'ignoreUnusedDeps')) {
    throw removedInV5(
      'features.ignoreUnusedDeps',
      'secondaries.include to publish what nothing imports',
      'ignore-unused-deps'
    );
  }

  // Kept as written: normalize calls a builder's get() when the build starts.
  const { version, shared, sharedMappings } = config;

  const normalized: DeclaredFederationConfig = {
    $version: DECLARED_CONFIG_VERSION,
    name: config.name ?? '',
    ...(version && { version }),
    exposes: normalizeExposes(config.exposes),
    ...(shared && { shared }),
    ...(sharedMappings && { sharedMappings }),
    chunkFiles: {
      prefix: config.chunkFiles?.prefix ?? DEFAULT_CHUNK_FILES.prefix,
      relative: config.chunkFiles?.relative ?? DEFAULT_CHUNK_FILES.relative,
    },
    externals: config.externals ?? [],
    features: {
      integrityHashes: config.features?.integrityHashes ?? false,
      strictImports: config.features?.strictImports ?? true,
    },
    ...(config.shareScope && { shareScope: config.shareScope }),
    platform: config.platform ?? 'browser',
  };

  return normalized;
}

// First, before anything here can throw: a Promise is what a get() called in the config returns,
// and handling its rejection keeps it from being reported as unhandled.
function assertNotPending(value: unknown, field: string, helper: string): void {
  if (typeof (value as Partial<PromiseLike<unknown>> | undefined)?.then !== 'function') return;
  (value as PromiseLike<unknown>).then(undefined, () => undefined);
  throw new Error(
    `'${field}' is a Promise, such as what ${helper}(...).get() returns. Leave .get() out; ` +
      'core calls it with the workspace root.'
  );
}

function normalizeExposes(exposes: FederationConfig['exposes']): Record<string, ExposeConfig> {
  if (!exposes) return {};
  return Object.fromEntries(
    Object.entries(exposes).map(([key, value]) => [
      key,
      typeof value === 'string' ? { file: value } : value,
    ])
  );
}
