import type {
  DeclaredFederationConfig,
  ExposeEntry,
  FederationConfig,
} from '../domain/config/federation-config.contract.js';
import { removedInV5 } from './migration-guide.js';
import { CHUNK_FILE_PREFIX } from '../domain/core/chunk.js';

// Bumped by every change to the declared config's shape; normalize reads only this one.
export const DECLARED_CONFIG_VERSION = 'v5-next.4';

/** Checks the config and fills its top-level defaults; builders in it are read at build start. */
export function withNativeFederation(config: FederationConfig): DeclaredFederationConfig {
  assertNotPending(config.shared, 'shared', 'fromPackageJson');
  assertNotPending(config.sharedMappings, 'sharedMappings', 'fromTsConfig');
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
  if (config.chunkNames && Object.hasOwn(config.chunkNames, 'importPrefix')) {
    throw removedInV5(
      'chunkNames.importPrefix',
      'features.chunksInImportMap: true if chunks must resolve through the import map; by ' +
        'default they are imported relatively',
      'chunk-import-prefix'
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
  const { shared, sharedMappings } = config;

  const normalized: DeclaredFederationConfig = {
    $version: DECLARED_CONFIG_VERSION,
    name: config.name ?? '',
    exposes: normalizeExposes(config.exposes),
    ...(shared && { shared }),
    ...(sharedMappings && { sharedMappings }),
    chunkNames: {
      filePrefix: config.chunkNames?.filePrefix ?? CHUNK_FILE_PREFIX,
    },
    externals: config.externals ?? [],
    features: {
      integrityHashes: config.features?.integrityHashes ?? false,
      strictImports: config.features?.strictImports ?? true,
      chunksInImportMap: config.features?.chunksInImportMap ?? false,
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

function normalizeExposes(exposes: FederationConfig['exposes']): Record<string, ExposeEntry> {
  if (!exposes) return {};
  return Object.fromEntries(
    Object.entries(exposes).map(([key, value]) => [
      key,
      typeof value === 'string' ? { file: value } : value,
    ])
  );
}
