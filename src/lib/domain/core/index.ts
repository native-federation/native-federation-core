export type {
  SharedInfo,
  DenseSharedInfo,
  FederationInfo,
  ExposesInfo,
  /** @deprecated Only the deprecated `bundleExposedAndMappings` returns it. */
  ArtifactInfo,
  ChunkInfo,
  ChunkMap,
  IntegrityMap,
  OutputFile,
} from './federation-info.contract.js';
export {
  type BuildNotificationOptions,
  BuildNotificationType,
} from './build-notification-options.contract.js';
export type {
  FederationOptions,
  NormalizedFederationOptions,
} from './federation-options.contract.js';
export type {
  EntryPoint,
  ExternalsCacheKey,
  NFBuildAdapterOptions,
  NFBuildAdapter,
  NFBuildAdapterResult,
  /** @deprecated Core never reads it: define the type in your adapter. */
  NFBuildAdapterContext,
  /** @deprecated Set `externals` on the `NFBuildAdapter`; `federationBuilder.init()` reads it. */
  NFAdapterInput,
  NFBundleKind,
} from './build-adapter.contract.js';
export { CHUNK_PREFIX, toChunkImport } from './chunk.js';
export type {
  /** @deprecated Use `federationBuilder`, which creates and owns the cache. */
  FederationCache,
} from './federation-cache.contract.js';
export type {
  /** @deprecated Core never reads a manifest; the orchestrator has its own type. */
  FederationManifest,
} from './manifest.contract.js';
