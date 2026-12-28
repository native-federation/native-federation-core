import type { FileReaderPort, WatchHandle, WatchPort } from '../domain/utils/io-port.contract.js';
import { statTarget } from './file-stamp.js';

interface FollowOptions {
  intervalMs: number;
  // The names, relative to the folder, an event may have been missed for.
  missedIn: (dir: string, recursive: boolean) => string[];
  onFailed: (dir: string) => void;
}

interface Followed {
  dir: string;
  opts: Parameters<WatchPort['watch']>[1];
  onEvent: Parameters<WatchPort['watch']>[2];
  // Which folder is watched; undefined while it is gone or cannot be watched.
  folder?: string;
  handle?: WatchHandle;
}

/**
 * A native watch follows the folder it was opened on, not its path: once that is removed and written
 * again it goes quiet. So look which folder is at the path, and open the watch again. A watch that
 * cannot be opened never throws: its handle is `failed`, and it is tried again.
 */
export function followFolders(
  io: FileReaderPort,
  watch: WatchPort['watch'],
  { intervalMs, missedIn, onFailed }: FollowOptions
): WatchPort['watch'] {
  const followed = new Set<Followed>();
  let timer: ReturnType<typeof setInterval> | undefined;

  // The inode alone can be handed out again to the folder that replaces it.
  const folderAt = (dir: string): string | undefined => {
    const folder = io.isDirectory(dir) && statTarget(io, dir);
    return folder ? `${folder.ino}:${folder.birthtimeMs}` : undefined;
  };

  const open = (w: Followed): boolean => {
    try {
      w.handle = watch(w.dir, w.opts, w.onEvent);
      return true;
    } catch {
      onFailed(w.dir);
      w.folder = undefined; // so the next check tries again
      return false;
    }
  };

  const check = () => {
    const changed: Followed[] = [];
    for (const w of followed) {
      const folder = folderAt(w.dir);
      if (folder === w.folder) {
        if (!w.handle?.failed) continue;
        onFailed(w.dir);
      }
      w.handle?.close();
      w.handle = undefined;
      w.folder = folder;
      changed.push(w);
    }
    // All are closed before one opens: an injected watch may share a handle between them.
    const missed: [Followed, string][] = [];
    for (const w of changed) {
      if (w.folder && !open(w)) continue;
      // Also of a folder that is gone: closing its watch drops the events that still wait.
      for (const name of missedIn(w.dir, w.opts.recursive)) missed.push([w, name]);
    }
    // A listener may close the watcher meanwhile.
    for (const [w, name] of missed) if (followed.has(w)) w.onEvent(name);
  };

  return (dir, opts, onEvent) => {
    // The folder is read before opening, so one replaced in between is seen at the next check.
    const w: Followed = { dir, opts, onEvent, folder: folderAt(dir) };
    const failed = !open(w);
    if (!opts.poll) {
      followed.add(w);
      // Keeps the process alive as an open watch does, also while the folder is gone.
      timer ??= setInterval(check, intervalMs);
    }
    return {
      failed,
      close() {
        w.handle?.close();
        followed.delete(w);
        if (followed.size) return;
        clearInterval(timer);
        timer = undefined;
      },
    };
  };
}
