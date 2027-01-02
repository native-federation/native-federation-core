// Adapter toolkit. May change between minors, so pin core with `~`. Exported functions take no io
// ports: a `*Core` variant keeps the port and stays unexported.

export { AbortedError } from './lib/utils/errors.js';
export type {
  DeclaredFederationConfig,
  NormalizedFederationConfig,
} from './lib/domain/config/federation-config.contract.js';

export type {
  AliasMap,
  AnalyzerOptions,
  ExportEntry,
  ImportEdge,
  ModuleAnalyzer,
  Resolve,
} from './lib/domain/core/analyzer.contract.js';

export { toDiskCase } from './lib/utils/disk-case.js';
export { logger, setLogLevel } from './lib/utils/logger.js';

export { toRequireResultSource } from './lib/utils/package/cjs-named-exports.js';

export { RebuildQueue, type TrackResult } from './lib/core/rebuild-queue.js';

export { getDefaultCachePath } from './lib/core/cache/cache-persistence.js';

export type {
  NfFileWatcher,
  NfFileWatcherOptions,
} from './lib/domain/utils/file-watcher.contract.js';
export { syncNfFileWatcher, createNfWatcher } from './lib/utils/file-watcher.js';
export type { WatchPort, WatchHandle } from './lib/domain/utils/io-port.contract.js';
export { linkedSharedDirs, sharedMappingDirs } from './lib/core/build/resolve-shared-dirs.js';
// Matches watcher paths against linkedSharedDirs; both are posix, never `path.sep`.
export { isUnderDir, isUnderAnyDir } from './lib/utils/path-patterns.js';
export { matchesName } from './lib/utils/path-patterns.js';
