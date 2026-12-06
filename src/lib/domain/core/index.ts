export type {
  SharedInfo,
  DenseSharedInfo,
  FederationInfo,
  ExposesInfo,
  /** @deprecated Only `bundleExposedAndMappings` returns it; removed from the API in v5. */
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
  NFAdapterOptions,
  NormalizedFederationOptions,
} from './federation-options.contract.js';
export type {
  EntryPoint,
  /** @deprecated Renamed to `SharedCacheKey`. */
  ExternalsCacheKey,
  MappingImportResolver,
  NFBundleOptions,
  /** @deprecated Renamed to `NFBundleOptions`. */
  NFBuildAdapterOptions,
  NFBuildAdapter,
  NFBundleOutput,
  NFBundleResult,
  /** @deprecated Renamed to `NFBundleOutput`. */
  NFBuildAdapterResult,
  /** @deprecated Core never reads it; it moves to the adapters in v5. */
  NFBuildAdapterContext,
  NFBundleKind,
  SharedCacheKey,
} from './build-adapter.contract.js';
export { CHUNK_PREFIX, toChunkImport, type ChunkNames } from './chunk.js';
export type { FederationCache } from './federation-cache.contract.js';
export type {
  AliasMap,
  AnalysisSession,
  BindingId,
  ImportEdge,
  ModuleAnalysis,
  ModuleNavigator,
  ProviderContext,
  Resolve,
  ResolveScope,
} from './providers.contract.js';
export type {
  /** @deprecated Core never reads a manifest; the orchestrator has its own type. Removed in v5. */
  FederationManifest,
} from './manifest.contract.js';
