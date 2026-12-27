import type { WatchPort } from './io-port.contract.js';

export interface NfFileWatcherOptions {
  /**
   * Default: Node's `fs`, which sweeps polled folders every `pollIntervalMs`. An implementation that
   * ignores `opts.poll` must itself notice a file that is replaced by a rename: nothing else watches
   * under a polled folder.
   */
  watch?: WatchPort['watch'];
  onChange?: (path: string) => void;
  /** Default: `300`. */
  pollIntervalMs?: number;
  /** Default: `0`, which reports each event at once. */
  debounceMs?: number;
  /**
   * Drops an event for a file that did not change since the last one: macOS replays events, which
   * would keep a rebuild loop busy. With `false`, one save can also report several times.
   * Default: `true`.
   */
  dedupeReplays?: boolean;
  /**
   * How long after a file's mtime an event that shows no change still passes, as it can be a second
   * save within one mtime tick. The default is twice a tick of 1s, the coarsest expected; raise it
   * for a coarser filesystem or a network mount whose clock runs behind. Default: `2000`.
   */
  replayGraceMs?: number;
}

interface AddPathsOptions {
  poll?: boolean;
}

export interface NfFileWatcher {
  addPaths(paths: string | readonly string[], opts?: AddPathsOptions): void;
  close(): Promise<void>;
  /**
   * Filled for every change, including when `onChange` is set: a listener-only consumer must
   * `clear()` or the set grows for the process lifetime.
   */
  get(): ReadonlySet<string>;
  clear(): void;
  mutate(fn: (dirtyPaths: Set<string>) => void): void;
}
