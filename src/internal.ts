// Adapter toolkit. May change between minors, so pin core with `~`. Exported functions take no io
// ports: a `*Core` variant keeps the port and stays unexported.

export { AbortedError } from './lib/utils/errors.js';
export type {
  DeclaredFederationConfig,
  NormalizedFederationConfig,
} from './lib/domain/config/federation-config.contract.js';

// What an adapter passes as `navigator` and `analysis`.
export type {
  AliasMap,
  AnalysisSession,
  BindingId,
  ImportEdge,
  ModuleAnalysis,
  ModuleNavigator,
  ProviderOptions,
  Resolve,
  ResolveScope,
} from './lib/domain/core/providers.contract.js';

export { toDiskCase } from './lib/utils/disk-case.js';
export { logger, setLogLevel } from './lib/utils/logger.js';

export { RebuildQueue, type TrackResult } from './lib/core/rebuild-queue.js';

export { getDefaultCachePath } from './lib/core/cache/cache-persistence.js';

export type {
  NfFileWatcher,
  NfFileWatcherOptions,
} from './lib/domain/utils/file-watcher.contract.js';
export { syncNfFileWatcher, createNfWatcher } from './lib/utils/file-watcher.js';
export type { WatchPort, WatchHandle } from './lib/domain/utils/io-port.contract.js';
export { linkedSharedDirs, sharedMappingDirs } from './lib/core/build/resolve-shared-dirs.js';
// Correlates watcher paths with linkedSharedDirs output; both are posix, so consumers
// must not hand-roll the prefix check with path.sep.
export { isUnderDir, isUnderAnyDir } from './lib/utils/path-patterns.js';
// For an adapter whose bundler does not read `bareImports` the way core does.
export { matchesName } from './lib/utils/path-patterns.js';
// For an adapter that turns a `require` of a shared package into an ES import.
export { toRequireResult } from './lib/utils/package/require-result.js';
