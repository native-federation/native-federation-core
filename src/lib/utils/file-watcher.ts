import { dirname, join, normalize, relative } from 'path';
import type { WatchHandle, WatchPort, FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { NfFileWatcher, NfFileWatcherOptions } from '../domain/utils/file-watcher.contract.js';
import { nodeIo } from './io/node-io-adapter.js';
import { logger } from './logger.js';
import { isOutsideNodeModules, isUnderDir, toPosix } from './path-patterns.js';
import { type FileStamp, sameStamp, stampOf, statTarget } from './file-stamp.js';
import { followFolders } from './follow-folders.js';

// Kept off the public NfFileWatcher type, so only core takes and consumes snapshots.
interface CreatedFiles {
  isNew(file: string): boolean;
  // After a successful run only; `told` is its modifiedFiles. See docs/architecture/file-watcher.md
  consume(told: readonly string[], builtAll: boolean): void;
}

interface CreatedFilesSource {
  snapshotCreated(): CreatedFiles;
}

export function createdFilesSource(watcher: NfFileWatcher): CreatedFilesSource | undefined {
  const source = watcher as Partial<CreatedFilesSource>;
  return typeof source.snapshotCreated === 'function' ? (source as CreatedFilesSource) : undefined;
}

export function createNfWatcher(options: NfFileWatcherOptions = {}): NfFileWatcher {
  return createNfWatcherCore(nodeIo, options);
}

export function createNfWatcherCore(
  io: WatchPort & FileReaderPort,
  options: NfFileWatcherOptions = {},
  now: () => number = Date.now
): NfFileWatcher & CreatedFilesSource {
  const { onChange } = options;
  const pollIntervalMs = options.pollIntervalMs ?? 300;
  const debounceMs = options.debounceMs ?? 0;
  const dedupeReplays = options.dedupeReplays ?? true;
  const replayGraceMs = options.replayGraceMs ?? 2000;
  const watchers = new Map<string, DirWatch>();
  const dirtyPaths = new Set<string>();
  const lastSeen = new Map<string, FileStamp>();
  // Files are watched through their directory: a save that replaces a file ends a watch on it.
  const trackedFiles = new Set<string>();
  const fileDirWatchers = new Map<string, DirWatch>();

  // One spelling per path, the one an event's path has.
  const keyOf = (p: string): string => {
    const posix = toPosix(normalize(p));
    return posix.length > 1 ? posix.replace(/\/+$/, '') : posix;
  };

  // A polled watch survives the inode replacement a native one misses, so it can stand in for a
  // native watch but never the other way round.
  const coversDir = (dir: string, poll: boolean): boolean => {
    for (const [watched, watch] of watchers) {
      if ((watch.poll || !poll) && isUnderDir(dir, watched)) return true;
    }
    return false;
  };

  // Not coversDir: a recursive native watch loses a file after a rename-replace save.
  const coveredByPolled = (file: string): boolean => {
    for (const [dir, watch] of watchers) {
      if (watch.poll && isUnderDir(file, dir)) return true;
    }
    return false;
  };

  const supersede = (dir: string, poll: boolean) => {
    for (const [key, watch] of watchers) {
      if (key === dir || (watch.poll && !poll) || !isUnderDir(key, dir)) continue;
      watch.handle.close();
      watchers.delete(key);
    }
    if (!poll) return;
    for (const [key, watch] of fileDirWatchers) {
      if (!isUnderDir(key, dir)) continue;
      watch.handle.close();
      fileDirWatchers.delete(key);
    }
  };

  // The inode stays out of the stamp: where it is unstable, this dedupe absorbs the poll's noise.
  const identityOf = (path: string): FileStamp | null => {
    const stat = statTarget(io, path);
    return stat ? stampOf(stat) : null;
  };

  // An unchanged stamp can hide a second write in one mtime tick, so a young file is delivered, as
  // is one dated in the future.
  const isReplay = (path: string, current: FileStamp | null, at: number): boolean => {
    if (!current) {
      lastSeen.delete(path); // deleted or renamed away — a rebuild must see it
      return false;
    }
    const previous = lastSeen.get(path);
    lastSeen.set(path, current);
    if (!previous || !sameStamp(previous, current)) return false;
    return at - current.mtimeMs >= replayGraceMs;
  };

  // An event for a path in `known` is an edit, any other existing path a create.
  const known = new Set<string>();
  const children = new Map<string, Set<string>>();
  // The version tells a path created again after a snapshot.
  const created = new Map<string, number>();
  let createVersion = 0;
  // Folders wait to be listed until the first snapshot, so a watcher no build reads lists nothing.
  let unlisted: string[] | undefined = [];

  const remember = (path: string) => {
    known.add(path);
    const parent = toPosix(dirname(path));
    let siblings = children.get(parent);
    if (!siblings) children.set(parent, (siblings = new Set()));
    siblings.add(path);
  };

  const forget = (path: string) => {
    known.delete(path);
    created.delete(path);
    children.get(toPosix(dirname(path)))?.delete(path);
    for (const child of children.get(path) ?? []) forget(child);
    children.delete(path);
  };

  // Symlinks are not followed, so a link cycle cannot recurse.
  const isRealDir = (path: string) => io.isDirectory(path) && !io.stat(path)?.isSymbolicLink;

  // node_modules is never an input.
  const listDir = (dir: string, asCreated: boolean) => {
    remember(dir);
    for (const name of io.readDir(dir)) {
      const entry = toPosix(join(dir, name));
      if (isRealDir(entry)) {
        if (name !== 'node_modules') listDir(entry, asCreated);
        continue;
      }
      if (known.has(entry)) continue;
      remember(entry);
      if (asCreated) created.set(entry, ++createVersion);
    }
  };

  const classify = (path: string) => {
    if (!io.exists(path)) return forget(path);
    if (!isOutsideNodeModules(path)) return;
    if (known.has(path)) return;
    created.set(path, ++createVersion);
    if (isRealDir(path)) return listDir(path, true);
    remember(path);
  };

  // After a folder was replaced or removed: what is in it, and the listed files it lacks.
  const missedIn = (dir: string, recursive: boolean): string[] => {
    const key = keyOf(dir);
    if (!recursive) {
      const listed = [...(children.get(key) ?? [])].map(path => relative(key, path));
      return [...io.readDir(key), ...listed];
    }
    listDir(key, true);
    return [...known]
      .filter(path => isUnderDir(path, key) && !isRealDir(path))
      .map(path => relative(key, path));
  };

  // Descriptor exhaustion fails every later directory too, so only the first failure warns.
  let watchFailures = 0;
  const watchFailed = (path: string) => {
    if (++watchFailures > 1) return logger.debug(`Could not watch path '${path}'.`);
    logger.warn(
      `Could not watch '${path}'. Changes there may not trigger a rebuild; ` +
        `run with verbose logging to see any further watch failures.`
    );
  };

  const watch = followFolders(io, options.watch ?? ((p, o, cb) => io.watch(p, o, cb)), {
    intervalMs: pollIntervalMs,
    missedIn,
    onFailed: watchFailed,
  });

  // A write emits several events per watch, and a tracked file under a recursive watch has two
  // watches; Node dispatches them all in one event-loop turn.
  const deliveredThisTurn = new Map<string, FileStamp | null>();
  const deliver = (path: string, at: number) => {
    if (dedupeReplays) {
      const identity = identityOf(path);
      const last = deliveredThisTurn.get(path);
      if (last !== undefined && sameStamp(last, identity)) return;
      if (isReplay(path, identity, at)) return;
      if (!deliveredThisTurn.size) setImmediate(() => deliveredThisTurn.clear()).unref?.();
      deliveredThisTurn.set(path, identity);
    }
    // Recorded before notifying: a listener may read get() synchronously.
    dirtyPaths.add(path);
    if (onChange) onChange(path);
  };

  // Each path keeps the time its first event arrived, so debounceMs does not eat the replay grace.
  const pending = new Map<string, number>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    for (const [p, at] of pending) deliver(p, at);
    pending.clear();
  };
  const notify = (path: string) => {
    const at = now();
    if (debounceMs <= 0) return deliver(path, at);
    if (!pending.has(path)) pending.set(path, at);
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, debounceMs);
    flushTimer.unref?.();
  };

  return {
    addPaths(paths, opts) {
      const list = typeof paths === 'string' ? [paths] : [...paths];
      const shouldPoll = !!opts?.poll;
      const poll = shouldPoll ? { intervalMs: pollIntervalMs } : undefined;
      for (const p of list) {
        if (io.isDirectory(p)) {
          const dir = keyOf(p);
          if (watchers.has(dir) || coversDir(dir, shouldPoll)) continue;
          if (unlisted) unlisted.push(dir);
          else listDir(dir, false);
          const handle = watch(p, { recursive: true, poll }, filename => {
            if (!filename) return;
            const changed = toPosix(join(p, filename));
            classify(changed);
            notify(changed);
          });
          if (handle.failed) {
            // Not kept: the watches it would supersede still work.
            handle.close();
            continue;
          }
          watchers.set(dir, { handle, poll: shouldPoll });
          supersede(dir, shouldPoll);
          continue;
        }

        const key = keyOf(p);
        if (trackedFiles.has(key)) continue;
        trackedFiles.add(key);
        if (io.exists(key)) remember(key);
        // Seed so the first replay after startup is already recognised as one.
        if (dedupeReplays && !lastSeen.has(key)) {
          const identity = identityOf(key);
          if (identity) lastSeen.set(key, identity);
        }

        if (coveredByPolled(key)) continue;
        const dir = toPosix(dirname(key));
        if (fileDirWatchers.has(dir)) continue;
        fileDirWatchers.set(dir, {
          handle: watch(dir, { recursive: false, poll }, filename => {
            if (!filename) return;
            const changed = toPosix(join(dir, filename));
            if (!trackedFiles.has(changed)) return;
            classify(changed);
            notify(changed);
          }),
          poll: shouldPoll,
        });
      }
    },

    get: () => dirtyPaths,
    clear: () => dirtyPaths.clear(),
    mutate: fn => fn(dirtyPaths),

    snapshotCreated() {
      for (const dir of unlisted ?? []) listDir(dir, false);
      unlisted = undefined;
      const taken = new Map(created);
      const knownThen = new Set(known);
      // A create still in the debounce window reaches a later run, which must see it as created.
      const waiting = new Set(pending.keys());
      return {
        isNew: file => {
          const key = toPosix(file);
          return taken.has(key) || !knownThen.has(key);
        },
        consume: (told, builtAll) => {
          const named = new Set(told.map(toPosix));
          for (const [path, version] of taken) {
            const done = named.has(path) || (builtAll && !atOrUnder(path, waiting));
            if (done && created.get(path) === version) created.delete(path);
          }
        },
      };
    },

    async close() {
      if (flushTimer) clearTimeout(flushTimer);
      for (const { handle } of [...watchers.values(), ...fileDirWatchers.values()]) {
        handle.close();
      }
      watchers.clear();
      fileDirWatchers.clear();
      // So that paths added after close() are watched, seeded and warned about anew.
      trackedFiles.clear();
      lastSeen.clear();
      known.clear();
      children.clear();
      created.clear();
      unlisted = [];
      deliveredThisTurn.clear();
      watchFailures = 0;
    },
  };
}

// A folder's pending event stands for the files created with it.
function atOrUnder(path: string, paths: ReadonlySet<string>): boolean {
  for (let at = path; ; at = toPosix(dirname(at))) {
    if (paths.has(at)) return true;
    if (toPosix(dirname(at)) === at) return false;
  }
}

interface DirWatch {
  handle: WatchHandle;
  poll: boolean;
}

/** Subscribes the watcher to the inputs the last build reported: `fb.inputs`. */
export function syncNfFileWatcher(
  watcher: NfFileWatcher,
  inputs: Iterable<string>,
  // What `linkedSharedDirs` returns: polled, since a rebuild replaces such a package's whole folder.
  linkedDirs: readonly string[] = []
): void {
  const files = [...inputs].filter(isOutsideNodeModules);
  if (files.length) watcher.addPaths(files);
  if (linkedDirs.length) watcher.addPaths(linkedDirs, { poll: true });
}
