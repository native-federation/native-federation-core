import { dirname, join } from 'path';
import type { WatchHandle, WatchPort, FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { NfFileWatcher, NfFileWatcherOptions } from '../domain/utils/file-watcher.contract.js';
import { nodeIo } from './io/node-io-adapter.js';
import { logger } from './logger.js';
import { isOutsideNodeModules, isUnderDir, toPosix } from './path-patterns.js';
import { type FileStamp, sameStamp, stampOf } from './file-stamp.js';

// What fb.build reads from core's own watcher: which modified files are new. Kept off the public
// NfFileWatcher type so only core takes and consumes snapshots.
interface CreatedFiles {
  // Created since the last successful run, or never seen by the watcher, as of the snapshot.
  isNew(file: string): boolean;
  // Forgets the snapshot's creates named in `told`, and after a run that built all, every one not
  // at or under a path still in the debounce window at the snapshot; never a path created again
  // since.
  consume(told: readonly string[], builtAll: boolean): void;
}

interface CreatedFilesSource {
  // The first snapshot lists the watched folders.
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
  const watch: WatchPort['watch'] = options.watch ?? ((p, o, cb) => io.watch(p, o, cb));
  const pollIntervalMs = options.pollIntervalMs ?? 300;
  const debounceMs = options.debounceMs ?? 0;
  const dedupeReplays = options.dedupeReplays ?? true;
  const replayGraceMs = options.replayGraceMs ?? 2000;
  const watchers = new Map<string, DirWatch>();
  const dirtyPaths = new Set<string>();
  const lastSeen = new Map<string, FileStamp>();
  // Files are watched through their containing directory, never individually;
  // trackedFiles narrows the directory's events back down to them. See
  // docs/architecture/file-watcher.md.
  const trackedFiles = new Set<string>();
  const fileDirWatchers = new Map<string, DirWatch>();

  // One key per directory, so the same dir spelled two ways does not open a second
  // handle. Both maps are keyed with it, and so are the coverage checks below.
  const dirKey = (p: string): string => {
    const posix = toPosix(p);
    return posix.length > 1 ? posix.replace(/\/+$/, '') : posix;
  };

  // A polled watch survives the inode replacement a native one misses (the reason
  // linkedDirs poll at all), so it can stand in for a native watch but never the
  // other way round.
  const coversDir = (dir: string, poll: boolean): boolean => {
    for (const [watched, watch] of watchers) {
      if ((watch.poll || !poll) && isUnderDir(dir, watched)) return true;
    }
    return false;
  };

  // Recursive fs.watch loses a file after a rename-replace save, so only a polled watch
  // may stand in for a tracked file's directory watch (docs/architecture/file-watcher.md).
  const coveredByPolled = (file: string): boolean => {
    for (const [dir, watch] of watchers) {
      if (watch.poll && isUnderDir(file, dir)) return true;
    }
    return false;
  };

  // A wider watch supersedes the narrower ones it covers -- bounded by the same two
  // rules: it must be at least as robust as what it replaces.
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

  // io.stat is lstat-based, so a symlink reports its own mtime and length, not the
  // target's. Follow it, as maxMtime does in resolve-shared-dirs.ts. The inode stays out of the
  // stamp: where it is unstable, this dedupe is what absorbs the poll's noise.
  const identityOf = (path: string): FileStamp | null => {
    let stat = io.stat(path);
    if (stat?.isSymbolicLink) stat = io.stat(io.realpath(path));
    return stat ? stampOf(stat) : null;
  };

  // Identity first, clock only for what identity cannot settle; a negative age
  // delivers. Why 2000 is the default: replayGraceMs in file-watcher.contract.ts.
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

  // An event for a path in `known` is an edit (an atomic save renames onto a known path); any
  // other existing path is a create. See docs/architecture/file-watcher.md.
  const known = new Set<string>();
  const knownDirs = new Set<string>();
  const children = new Map<string, Set<string>>();
  // Add-only until consumed or deleted; the version tells a path created again after a snapshot.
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
    if (!knownDirs.delete(path)) return;
    for (const child of children.get(path) ?? []) forget(child);
    children.delete(path);
  };

  // Symlinks are not followed, so a link cycle cannot recurse; node_modules is never an input.
  const listDir = (dir: string, asCreated: boolean) => {
    knownDirs.add(dir);
    remember(dir);
    for (const name of io.readDir(dir)) {
      const entry = toPosix(join(dir, name));
      if (known.has(entry)) continue;
      if (!io.stat(entry)?.isSymbolicLink && io.isDirectory(entry)) {
        if (name !== 'node_modules') listDir(entry, asCreated);
        continue;
      }
      remember(entry);
      if (asCreated) created.set(entry, ++createVersion);
    }
  };

  const classify = (path: string) => {
    if (!isOutsideNodeModules(path)) return;
    if (!io.exists(path)) return forget(path);
    if (known.has(path)) return;
    created.set(path, ++createVersion);
    if (io.isDirectory(path) && !io.stat(path)?.isSymbolicLink) return listDir(path, true);
    remember(path);
  };

  // Warn once, then fall back to debug: descriptor exhaustion fails every
  // subsequent directory too.
  let watchFailures = 0;
  const watchFailed = (path: string) => {
    if (++watchFailures > 1) return logger.debug(`Could not watch path '${path}'.`);
    logger.warn(
      `Could not watch '${path}'. Changes there will not trigger a rebuild; ` +
        `run with verbose logging to see any further watch failures.`
    );
  };

  // A write emits several events per watch, and a tracked file under a recursive watch has two
  // watches; Node dispatches them all in one event-loop turn. Within a turn, a report that finds
  // the file as the last delivered one left it adds nothing.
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
    // Record before notifying: a listener may read get() synchronously and must
    // see itself.
    dirtyPaths.add(path);
    if (onChange) onChange(path);
  };

  // Coalesce bursts (ng-packagr emits several writes per rebuild) into one flush.
  // Each path keeps the time its first event arrived, so debounceMs is not
  // subtracted from the replay grace window.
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
          const dir = dirKey(p);
          if (watchers.has(dir) || coversDir(dir, shouldPoll)) continue;
          if (unlisted) unlisted.push(dir);
          else listDir(dir, false);
          try {
            watchers.set(dir, {
              handle: watch(p, { recursive: true, poll }, filename => {
                if (!filename) return;
                const changed = toPosix(join(p, filename));
                classify(changed);
                notify(changed);
              }),
              poll: shouldPoll,
            });
          } catch {
            watchFailed(p);
            continue;
          }
          supersede(dir, shouldPoll);
          continue;
        }

        const key = toPosix(p);
        if (trackedFiles.has(key)) continue;
        trackedFiles.add(key);
        if (io.exists(key)) remember(key);
        // Seed so the first replay after startup is already recognised as one.
        if (dedupeReplays && !lastSeen.has(key)) {
          const identity = identityOf(key);
          if (identity) lastSeen.set(key, identity);
        }

        if (coveredByPolled(key)) continue;
        const dir = dirKey(dirname(p));
        if (fileDirWatchers.has(dir)) continue;
        try {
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
        } catch {
          watchFailed(dir);
        }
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
      // Everything below gates work in addPaths, so a re-add after close() has to
      // redo it: reopen the watches, re-seed rather than trust a stale identity, and
      // warn again on the first failure.
      trackedFiles.clear();
      lastSeen.clear();
      known.clear();
      knownDirs.clear();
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
  /** Polled rather than natively watched, so it also survives inode replacement. */
  poll: boolean;
}

/** Subscribes the watcher to the inputs the last build reported: `fb.inputs`. */
export function syncNfFileWatcher(
  watcher: NfFileWatcher,
  inputs: Iterable<string>,
  // Realpath'd dirs of symlinked (npm-linked) shared packages — watched despite
  // living under node_modules. See core's `linkedSharedDirs`.
  linkedDirs: readonly string[] = []
): void {
  const files = [...inputs].filter(isOutsideNodeModules);
  if (files.length) watcher.addPaths(files);
  if (linkedDirs.length) watcher.addPaths(linkedDirs, { poll: true });
}
