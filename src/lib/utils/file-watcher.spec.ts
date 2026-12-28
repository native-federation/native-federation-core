import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { createNfWatcherCore, syncNfFileWatcher } from './file-watcher.js';
import { createMemoryIo } from './io/__test-helpers__/memory-io.js';
import { logger } from './logger.js';
import { toPosix } from './path-patterns.js';
import type { NfFileWatcherOptions } from '../domain/utils/file-watcher.contract.js';
import type { WatchHandle } from '../domain/utils/io-port.contract.js';

// A fixed clock keeps the replay grace window (2000ms after a path's mtime)
// deterministic; memory-io reports mtime 0 unless setMtime says otherwise, which
// would make every seeded file look ancient against a real Date.now().
const NOW = 1_700_000_000_000;
const clock = () => NOW;
const AGED = NOW - 60_000; // well outside the grace window
const posix = (p: string): string => path.resolve(p).replace(/\\/g, '/');

// Tracked files are watched through their containing directory, so an event for one
// arrives on that directory carrying the entry name.
const emitFile = (io: ReturnType<typeof createMemoryIo>, file: string): void =>
  io.emit(path.dirname(file), path.basename(file));

describe('createNfWatcherCore', () => {
  it('accumulates changed paths in dirtyPaths when no onChange handler is given', () => {
    const dir = path.resolve('/proj/src');
    const io = createMemoryIo().setDir(dir);
    const watcher = createNfWatcherCore(io, {});

    watcher.addPaths(dir);
    io.emit(dir, 'a.ts');

    expect([...watcher.get()]).toEqual([`${dir.replace(/\\/g, '/')}/a.ts`]);
  });

  // Both channels must fire: the angular-adapter build builder wakes its rebuild
  // loop from onChange but reads *which* files changed from get()/clear().
  it('buffers into dirtyPaths and invokes onChange when a handler is provided', () => {
    const file = path.resolve('/proj/file.ts');
    const io = createMemoryIo().setFile(file, '').setMtime(file, AGED);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths(file);
    io.setMtime(file, NOW); // the save the event reports
    emitFile(io, file);

    expect(onChange).toHaveBeenCalledWith(posix(file));
    expect([...watcher.get()]).toEqual([posix(file)]);
  });

  it('has already recorded the path by the time onChange runs', () => {
    const file = path.resolve('/proj/file.ts');
    const io = createMemoryIo().setFile(file, '').setMtime(file, AGED);
    const seen: string[][] = [];
    const watcher = createNfWatcherCore(
      io,
      { onChange: () => seen.push([...watcher.get()]) },
      clock
    );

    watcher.addPaths(file);
    io.setMtime(file, NOW);
    emitFile(io, file);

    expect(seen).toEqual([[posix(file)]]);
  });

  it('does not register the same path twice', () => {
    const dir = path.resolve('/proj/src');
    const io = createMemoryIo().setDir(dir);
    const spy = vi.spyOn(io, 'watch');
    const watcher = createNfWatcherCore(io, {});

    watcher.addPaths([dir, dir]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  // A directory watch that never opened takes every source under it down with it,
  // so the first failure is a warning rather than a debug line. Subsequent ones
  // drop back to debug: descriptor exhaustion fails every directory after the first.
  it('warns once (and swallows) when a path cannot be watched', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const io = createMemoryIo();
    io.watch = () => {
      throw new Error('boom');
    };

    const watcher = createNfWatcherCore(io, {});
    expect(() => watcher.addPaths(['/a/one.ts', '/b/two.ts', '/c/three.ts'])).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('/a');
    expect(debug).toHaveBeenCalledTimes(2);
    warn.mockRestore();
    debug.mockRestore();
  });

  // close() reopens everything on the next add, so the visibility resets with it.
  it('warns again on the first failure after close()', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const io = createMemoryIo();
    io.watch = () => {
      throw new Error('boom');
    };

    const watcher = createNfWatcherCore(io, {});
    watcher.addPaths('/a/one.ts');
    await watcher.close();
    watcher.addPaths('/b/two.ts');

    expect(warn).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it('passes the poll option to io.watch for polled paths', () => {
    const dir = path.resolve('/proj/src');
    const io = createMemoryIo().setDir(dir);
    const spy = vi.spyOn(io, 'watch');
    const watcher = createNfWatcherCore(io, { pollIntervalMs: 250 });

    watcher.addPaths(dir, { poll: true });

    expect(spy).toHaveBeenCalledWith(
      dir,
      expect.objectContaining({ recursive: true, poll: { intervalMs: 250 } }),
      expect.any(Function)
    );
  });

  // The bundled poll is dependency-free but sweeps the tree; a host that already ships a
  // real watcher (watchpack, @parcel/watcher) supplies it here instead.
  it('uses an injected watch implementation in place of the io port', () => {
    const dir = path.resolve('/proj/src');
    const io = createMemoryIo().setDir(dir);
    const ioWatch = vi.spyOn(io, 'watch');
    const onChange = vi.fn();

    const calls: string[] = [];
    let emit: (f: string) => void = () => {};
    const watch = vi.fn((p: string, _o: unknown, cb: (f: string | null) => void) => {
      calls.push(p);
      emit = cb;
      return { close: () => {} };
    }) as unknown as NonNullable<NfFileWatcherOptions['watch']>;

    const watcher = createNfWatcherCore(io, { watch, onChange });
    watcher.addPaths(dir, { poll: true });

    expect(calls).toEqual([dir]);
    expect(ioWatch).not.toHaveBeenCalled();

    emit('a.js');
    expect(onChange).toHaveBeenCalledWith(toPosix(path.join(dir, 'a.js')));
  });

  it('coalesces a burst of events into one delivery per path when debounced', () => {
    vi.useFakeTimers();
    const dir = path.resolve('/proj/src').replace(/\\/g, '/');
    const io = createMemoryIo().setDir(dir);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange, debounceMs: 50 });

    watcher.addPaths(dir);
    io.emit(dir, 'a.ts');
    io.emit(dir, 'a.ts');
    io.emit(dir, 'b.ts');

    expect(onChange).not.toHaveBeenCalled(); // nothing before the quiet window elapses

    vi.advanceTimersByTime(50);

    expect(onChange).toHaveBeenCalledTimes(2); // a.ts + b.ts, deduped
    expect(onChange).toHaveBeenCalledWith(`${dir}/a.ts`);
    expect(onChange).toHaveBeenCalledWith(`${dir}/b.ts`);
    vi.useRealTimers();
  });

  it('clear() empties the dirty set and close() stops watchers', async () => {
    const dir = path.resolve('/proj/src');
    const io = createMemoryIo().setDir(dir);
    const watcher = createNfWatcherCore(io, {});

    watcher.addPaths(dir);
    io.emit(dir, 'a.ts');
    expect(watcher.get().size).toBe(1);

    watcher.clear();
    expect(watcher.get().size).toBe(0);

    await watcher.close();
    io.emit(dir, 'b.ts'); // watcher closed → no effect
    expect(watcher.get().size).toBe(0);
  });
});

// A per-file fs.watch handle dies when an editor saves by rename-replace (JetBrains
// "safe write", vim backupcopy=no): the inode it holds is gone and every later edit
// goes unreported. Watching the containing directory survives that.
describe('createNfWatcherCore file watches', () => {
  const dir = path.resolve('/proj/src');
  const a = path.join(dir, 'a.ts');
  const b = path.join(dir, 'b.ts');

  it('watches the containing directory rather than the file itself', () => {
    const io = createMemoryIo().setFile(a, '');
    const spy = vi.spyOn(io, 'watch');

    createNfWatcherCore(io, {}, clock).addPaths(a);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      posix(dir),
      expect.objectContaining({ recursive: false }),
      expect.any(Function)
    );
  });

  it('opens one watch for every tracked file sharing a directory', () => {
    const io = createMemoryIo().setFile(a, '').setFile(b, '');
    const spy = vi.spyOn(io, 'watch');

    createNfWatcherCore(io, {}, clock).addPaths([a, b]);

    expect(spy).toHaveBeenCalledTimes(1);
  });

  // The directory reports every entry, so the tracked set has to narrow it back
  // down to the event surface per-file watching had.
  it('ignores events for untracked neighbours in a watched directory', () => {
    const io = createMemoryIo().setFile(a, '').setMtime(a, AGED).setFile(b, '');
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(a);
    io.emit(dir, 'b.ts');
    expect(watcher.get().size).toBe(0);

    io.setMtime(a, NOW);
    io.emit(dir, 'a.ts');
    expect([...watcher.get()]).toEqual([posix(a)]);
  });

  it('reports a file created after it was added', () => {
    const io = createMemoryIo().setDir(dir);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(a); // does not exist yet — nothing to seed
    io.setFile(a, '').setMtime(a, NOW);
    io.emit(dir, 'a.ts');

    expect([...watcher.get()]).toEqual([posix(a)]);
  });

  // Verified against node 24 on Linux: fs.watch with recursive:true keeps a per-file
  // inode watch of its own, so a rename-replace save inside a recursively watched dir
  // silences that file permanently while a non-recursive watch on the same dir keeps
  // reporting it. A recursive watch therefore never stands in for a tracked file's own
  // directory watch, however wide it is.
  it('still watches a tracked file through its own dir when a recursive dir covers it', () => {
    const io = createMemoryIo().setDir(dir).setFile(a, '');
    const spy = vi.spyOn(io, 'watch');
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(dir);
    watcher.addPaths(a);

    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(
      2,
      posix(dir),
      expect.objectContaining({ recursive: false }),
      expect.any(Function)
    );
  });

  // A polled watch is mtime-scanned rather than inode-bound, so it is the one kind that
  // can take over from a file's own watch.
  it('leaves a tracked file to a polled directory that covers it', () => {
    const io = createMemoryIo().setDir(dir).setFile(a, '');
    const spy = vi.spyOn(io, 'watch');
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(dir, { poll: true });
    watcher.addPaths(a);

    expect(spy).toHaveBeenCalledTimes(1);
  });

  // syncNfFileWatcher adds the build's input files before its directories, and an
  // adapter watching both a mapping dir and its compiled inputs hits the same order.
  // The file's own watch has to survive that, for the rename-replace reason above.
  it('keeps a file watch when a native directory covering it is added afterwards', () => {
    const io = createMemoryIo().setDir(dir).setFile(a, '').setMtime(a, AGED);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths(a);
    watcher.addPaths(dir);
    io.setMtime(a, NOW);

    // Both watches are live and both report in the same turn (measured on Node 24,
    // Linux); the second report finds the file unchanged and is dropped.
    emitFile(io, a);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect([...watcher.get()]).toEqual([posix(a)]);
  });

  it('delivers a report in the same turn once the file has changed again', () => {
    const io = createMemoryIo().setDir(dir).setFile(a, '').setMtime(a, AGED);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths(a);
    io.setMtime(a, NOW);
    emitFile(io, a);
    io.setFile(a, 'x');
    emitFile(io, a);

    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('delivers an unchanged file again in the next turn, inside the grace window', async () => {
    const io = createMemoryIo().setDir(dir).setFile(a, '').setMtime(a, AGED);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths(a);
    io.setMtime(a, NOW);
    emitFile(io, a);
    await new Promise(resolve => setImmediate(resolve));
    emitFile(io, a);

    // Two saves inside one mtime tick look the same; only the turn tells them apart.
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('supersedes a file watch when a polled directory covering it is added afterwards', () => {
    const io = createMemoryIo().setDir(dir).setFile(a, '').setMtime(a, AGED);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths(a);
    watcher.addPaths(dir, { poll: true });
    io.setMtime(a, NOW);

    emitFile(io, a); // the file's own watch was closed; only the polled dir reports
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('supersedes a narrower directory watch when a broader one is added', () => {
    const nested = path.join(dir, 'nested');
    const file = path.join(nested, 'other.ts');
    const io = createMemoryIo().setDir(dir).setDir(nested).setFile(file, '').setMtime(file, AGED);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths([nested, dir]);

    io.setMtime(file, NOW);
    io.emit(nested, 'other.ts'); // the superseded handle is closed, so nothing here
    expect(onChange).not.toHaveBeenCalled();

    io.emit(dir, path.join('nested', 'other.ts'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect([...watcher.get()]).toEqual([posix(file)]);
  });

  it('treats the same directory spelled two ways as one watch', () => {
    const io = createMemoryIo().setDir(dir);
    const spy = vi.spyOn(io, 'watch');

    createNfWatcherCore(io, {}, clock).addPaths([dir, dir + path.sep, dir + '/']);

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('close() stops the directory watches opened for files', async () => {
    const io = createMemoryIo().setFile(a, '').setMtime(a, AGED);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(a);
    await watcher.close();

    io.setMtime(a, NOW);
    io.emit(dir, 'a.ts');
    expect(watcher.get().size).toBe(0);
  });
});

// linkedDirs are polled because ng-packagr's atomic dist rewrites change the inode and
// defeat fs.watch, so a native watch must never stand in for a polled one -- only the
// other way round.
describe('createNfWatcherCore poll coverage', () => {
  const parent = path.resolve('/dev/lib');
  const dist = path.join(parent, 'dist');
  const emitted = path.join(dist, 'index.mjs');
  const io = () => createMemoryIo().setDir(parent).setDir(dist);

  it('keeps a polled watch when a native directory covering it is added after', () => {
    const memory = io();
    const watcher = createNfWatcherCore(memory, {}, clock);

    watcher.addPaths(dist, { poll: true });
    watcher.addPaths(parent);

    memory.emit(dist, 'index.mjs'); // polled handle still live
    expect([...watcher.get()]).toEqual([posix(emitted)]);
  });

  it('still opens a polled watch when a native directory already covers it', () => {
    const memory = io();
    const spy = vi.spyOn(memory, 'watch');
    const watcher = createNfWatcherCore(memory, { pollIntervalMs: 250 }, clock);

    watcher.addPaths(parent);
    watcher.addPaths(dist, { poll: true });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith(
      dist,
      expect.objectContaining({ poll: { intervalMs: 250 } }),
      expect.any(Function)
    );
  });

  it('lets a polled directory supersede a native watch under it', () => {
    const memory = io();
    const watcher = createNfWatcherCore(memory, {}, clock);

    watcher.addPaths(dist);
    watcher.addPaths(parent, { poll: true });

    memory.emit(dist, 'index.mjs'); // native handle closed
    expect(watcher.get().size).toBe(0);

    memory.emit(parent, path.join('dist', 'index.mjs'));
    expect([...watcher.get()]).toEqual([posix(emitted)]);
  });
});

// macOS FSEvents re-delivers 'changed' for recently edited files roughly every 30s
// with mtime untouched. Once the watch list covers every compiled source, that
// replay alone keeps a rebuild loop awake forever (angular-adapter#96).
describe('createNfWatcherCore replay dedupe', () => {
  const file = path.resolve('/proj/file.ts');
  const seeded = () => createMemoryIo().setFile(file, '').setMtime(file, AGED);

  it('drops a replayed same-mtime event from both channels', () => {
    const io = seeded();
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths(file);
    emitFile(io, file);
    emitFile(io, file);

    expect(onChange).not.toHaveBeenCalled();
    expect(watcher.get().size).toBe(0);
  });

  // Both cases the equality check alone would swallow: a second save inside one
  // mtime tick, and an edit landing between the build and addPaths' seed.
  it('passes an unchanged-mtime event still inside the grace window', () => {
    const io = createMemoryIo()
      .setFile(file, '')
      .setMtime(file, NOW - 500);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(file);
    emitFile(io, file);

    expect([...watcher.get()]).toEqual([posix(file)]);
  });

  it('passes once the mtime advances, then drops the replay of that event', () => {
    const io = seeded();
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange }, clock);

    watcher.addPaths(file);
    io.setMtime(file, NOW - 30_000);
    emitFile(io, file);
    emitFile(io, file);

    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('passes when the file has vanished', () => {
    const io = seeded();
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(file);
    io.remove(file);
    emitFile(io, file);

    expect([...watcher.get()]).toEqual([posix(file)]);
  });

  // Entries of a watched directory are never seeded (that would mean walking the
  // tree), so they seed themselves on the event that first reports them.
  it('passes the first event for an unseeded file under a watched directory', () => {
    const dir = path.resolve('/proj/src');
    const entry = path.join(dir, 'a.ts');
    const io = createMemoryIo().setDir(dir).setFile(entry, '').setMtime(entry, AGED);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(dir);
    io.emit(dir, 'a.ts');
    expect([...watcher.get()]).toEqual([posix(entry)]);

    watcher.clear();
    io.emit(dir, 'a.ts');
    expect(watcher.get().size).toBe(0);
  });

  // The clock is only consulted when mtime *and* length both match. A save that
  // changed how much it wrote is settled without it, which is what keeps a wrong
  // age (event-loop stall, server-clock skew) from swallowing the common case.
  it('passes an aged same-mtime event whose length changed', () => {
    const io = seeded();
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(file);
    io.setFile(file, 'export const a = 1;\n'); // mtime deliberately left at AGED
    emitFile(io, file);

    expect([...watcher.get()]).toEqual([posix(file)]);
  });

  // A replace that keeps size and restores an old mtime (cp -p, rsync -a, tar) is what the
  // poll now reports by inode; ctime is the only part of the identity that still moves.
  it('passes an aged same-mtime, same-length event whose ctime changed', () => {
    const io = seeded().setCtime(file, AGED);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(file);
    io.setCtime(file, NOW - 10);
    emitFile(io, file);

    expect([...watcher.get()]).toEqual([posix(file)]);
  });

  it('drops the replay of an event whose ctime is unchanged', () => {
    const io = seeded().setCtime(file, AGED);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(file);
    io.setCtime(file, NOW - 10);
    emitFile(io, file);
    watcher.clear();
    emitFile(io, file);

    expect(watcher.get().size).toBe(0);
  });

  // A network mount whose server clock runs ahead stamps mtimes in the future, so
  // the age goes negative. That has to read as recent (deliver), not as aged: the
  // dedupe going quiet costs a spurious rebuild, dropping the event costs an edit.
  it('delivers when the mtime is in the future', () => {
    const io = createMemoryIo()
      .setFile(file, '')
      .setMtime(file, NOW + 60_000);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(file);
    emitFile(io, file);

    expect([...watcher.get()]).toEqual([posix(file)]);
  });

  // Otherwise debounceMs is subtracted from the window: the event below has 100ms
  // of grace left on arrival and none by the time the flush runs.
  it('measures the grace window from event arrival, not from the debounced flush', () => {
    vi.useFakeTimers();
    let t = NOW;
    const io = createMemoryIo()
      .setFile(file, '')
      .setMtime(file, NOW - 1900);
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange, debounceMs: 300 }, () => t);

    watcher.addPaths(file);
    emitFile(io, file);
    t = NOW + 300;
    vi.advanceTimersByTime(300);

    expect(onChange).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('delivers every event when dedupeReplays is off', () => {
    const io = seeded();
    const onChange = vi.fn();
    const watcher = createNfWatcherCore(io, { onChange, dedupeReplays: false }, clock);

    watcher.addPaths(file);
    emitFile(io, file);
    emitFile(io, file);

    expect(onChange).toHaveBeenCalledTimes(2);
  });

  // io.stat is lstat-based: without following the link, an edit to the target is
  // invisible and every event for a symlinked source looks like a replay.
  it('compares the target mtime for a symlinked file', () => {
    const link = path.resolve('/proj/link.ts');
    const target = path.resolve('/dev/lib/real.ts');
    const io = createMemoryIo()
      .setFile(target, '')
      .setSymlink(link, target)
      .setMtime(link, AGED)
      .setMtime(target, AGED);
    const watcher = createNfWatcherCore(io, {}, clock);

    watcher.addPaths(link);
    io.setMtime(target, NOW - 10_000); // target edited; the link's own mtime stands

    emitFile(io, link);

    expect([...watcher.get()]).toEqual([posix(link)]);
  });
});

describe('createNfWatcherCore: created or edited', () => {
  const dir = path.resolve('/proj');
  const at = (rel: string) => posix(path.join(dir, rel));
  // A watcher over /proj after its listing, which holds src/a.ts and src/b.ts.
  const setup = (debounceMs = 0) => {
    const io = createMemoryIo()
      .setDir(dir)
      .setFile(path.join(dir, 'src/a.ts'), 'a')
      .setFile(path.join(dir, 'src/b.ts'), 'b');
    const watcher = createNfWatcherCore(io, { dedupeReplays: false, debounceMs });
    watcher.addPaths(dir);
    // The first build's snapshot lists the folders.
    watcher.snapshotCreated();
    const write = (rel: string, text = 'new') => {
      io.setFile(path.join(dir, rel), text);
      io.emit(dir, rel);
    };
    const remove = (rel: string) => {
      io.removeDir(path.join(dir, rel));
      io.emit(dir, rel);
    };
    return { io, watcher, write, remove };
  };

  it('counts an edit to a listed file as an edit', () => {
    const { watcher, write } = setup();

    write('src/a.ts', 'a, edited');

    expect(watcher.snapshotCreated().isNew(at('src/a.ts'))).toBe(false);
  });

  it('counts a new file as created', () => {
    const { watcher, write } = setup();

    write('src/c.ts');

    expect(watcher.snapshotCreated().isNew(at('src/c.ts'))).toBe(true);
  });

  it('forgets a deleted file', () => {
    const { watcher, remove } = setup();

    remove('src/a.ts');

    expect(watcher.snapshotCreated().isNew(at('src/a.ts'))).toBe(true);
  });

  // An editor writes a temp file, then renames it onto the file it saves.
  it('counts an atomic save onto a listed file as an edit', () => {
    const { io, watcher, write } = setup();

    write('src/a.ts.tmp', 'a, edited');
    io.remove(path.join(dir, 'src/a.ts.tmp'));
    io.emit(dir, 'src/a.ts.tmp');
    write('src/a.ts', 'a, edited');

    expect(watcher.snapshotCreated().isNew(at('src/a.ts'))).toBe(false);
  });

  it('counts a path it never saw as new', () => {
    const { watcher } = setup();

    expect(watcher.snapshotCreated().isNew(posix('/elsewhere/x.ts'))).toBe(true);
  });

  // A folder moved in arrives as one event; its files are created with it.
  it('counts every file of a new folder as created on its first event', () => {
    const { io, watcher } = setup();

    io.setFile(path.join(dir, 'lib/x.ts'), 'x').setFile(path.join(dir, 'lib/deep/y.ts'), 'y');
    io.emit(dir, 'lib');
    const snapshot = watcher.snapshotCreated();

    expect(snapshot.isNew(at('lib'))).toBe(true);
    expect(snapshot.isNew(at('lib/x.ts'))).toBe(true);
    expect(snapshot.isNew(at('lib/deep/y.ts'))).toBe(true);
    snapshot.consume([], true);
    expect(watcher.snapshotCreated().isNew(at('lib/deep/y.ts'))).toBe(false);
  });

  it('forgets every file under a deleted folder, so a re-created one counts as created', () => {
    const { watcher, write, remove } = setup();

    remove('src');
    expect(watcher.snapshotCreated().isNew(at('src/b.ts'))).toBe(true);
    write('src/b.ts', 'b, again');

    expect(watcher.snapshotCreated().isNew(at('src/b.ts'))).toBe(true);
  });

  it('consumes the snapshot only, keeping a create that came after it', () => {
    const { watcher, write } = setup();

    write('src/c.ts');
    const snapshot = watcher.snapshotCreated();
    write('src/d.ts');
    snapshot.consume([], true);
    const next = watcher.snapshotCreated();

    expect(next.isNew(at('src/c.ts'))).toBe(false);
    expect(next.isNew(at('src/d.ts'))).toBe(true);
  });

  it('keeps a path deleted and created again after the snapshot', () => {
    const { watcher, write, remove } = setup();

    write('src/c.ts');
    const snapshot = watcher.snapshotCreated();
    remove('src/c.ts');
    write('src/c.ts', 'c, again');
    snapshot.consume([], true);

    expect(watcher.snapshotCreated().isNew(at('src/c.ts'))).toBe(true);
  });

  // The run took its snapshot while c.ts waited out the debounce, so its modifiedFiles lack it.
  it('keeps a create still in the debounce window for the run that receives it', () => {
    vi.useFakeTimers();
    try {
      const { watcher, write } = setup(50);

      write('src/c.ts');
      const run = watcher.snapshotCreated();
      run.consume([...watcher.get()], false);
      vi.advanceTimersByTime(50);

      expect([...watcher.get()]).toEqual([at('src/c.ts')]);
      expect(watcher.snapshotCreated().isNew(at('src/c.ts'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // A run given no modifiedFiles took its snapshot after c.ts was
  // delivered and while d.ts waited out the debounce: d.ts reaches the next run as created.
  it('consumes, when given no modifiedFiles, only the creates delivered by the snapshot', () => {
    vi.useFakeTimers();
    try {
      const { watcher, write } = setup(50);

      write('src/c.ts');
      vi.advanceTimersByTime(50);
      write('src/d.ts');
      watcher.snapshotCreated().consume([], true);
      vi.advanceTimersByTime(50);
      const next = watcher.snapshotCreated();

      expect([...watcher.get()]).toEqual([at('src/c.ts'), at('src/d.ts')]);
      expect(next.isNew(at('src/c.ts'))).toBe(false);
      expect(next.isNew(at('src/d.ts'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // A loop that reads get(), then clear()s, then builds all: what it read was delivered.
  it('consumes, after a clear(), the delivered creates of a run that built all', () => {
    vi.useFakeTimers();
    try {
      const { watcher, write } = setup(50);

      write('src/c.ts');
      vi.advanceTimersByTime(50);
      write('src/d.ts');
      watcher.clear();
      watcher.snapshotCreated().consume([], true);
      vi.advanceTimersByTime(50);
      const next = watcher.snapshotCreated();

      expect(next.isNew(at('src/c.ts'))).toBe(false);
      expect(next.isNew(at('src/d.ts'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // A folder moved in while the run started: its files wait with its event.
  it('keeps, after a run that built all, the files of a folder still in the debounce window', () => {
    vi.useFakeTimers();
    try {
      const { io, watcher } = setup(50);

      io.setFile(path.join(dir, 'lib/x.ts'), 'x');
      io.emit(dir, 'lib');
      watcher.snapshotCreated().consume([], true);
      vi.advanceTimersByTime(50);

      expect(watcher.snapshotCreated().isNew(at('lib/x.ts'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // A folder's event says nothing of a file created under it later: the run told [src] took its
  // snapshot while c.ts waited out the debounce.
  it('consumes exactly the paths a run is told, not the creates under a told folder', () => {
    vi.useFakeTimers();
    try {
      const { io, watcher, write } = setup(50);

      io.emit(dir, 'src');
      vi.advanceTimersByTime(50);
      write('src/c.ts');
      watcher.snapshotCreated().consume([at('src')], false);
      vi.advanceTimersByTime(50);

      expect(watcher.snapshotCreated().isNew(at('src/c.ts'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('consumes only the creates in the modifiedFiles it is given', () => {
    const { watcher, write } = setup();

    write('src/c.ts');
    write('src/d.ts');
    watcher.snapshotCreated().consume([at('src/c.ts')], false);
    const next = watcher.snapshotCreated();

    expect(next.isNew(at('src/c.ts'))).toBe(false);
    expect(next.isNew(at('src/d.ts'))).toBe(true);
  });

  it('keeps every create when a run fails and consumes nothing', () => {
    const { watcher, write } = setup();

    write('src/c.ts');
    watcher.snapshotCreated();

    expect(watcher.snapshotCreated().isNew(at('src/c.ts'))).toBe(true);
  });

  it('consumes a create that was deleted before the run', () => {
    const { watcher, write, remove } = setup();

    write('src/c.ts');
    remove('src/c.ts');
    const snapshot = watcher.snapshotCreated();
    expect(snapshot.isNew(at('src/c.ts'))).toBe(true);
    snapshot.consume([], true);
    write('src/c.ts', 'c, again');
    const again = watcher.snapshotCreated();
    again.consume([], true);
    write('src/c.ts', 'c, edited');

    expect(again.isNew(at('src/c.ts'))).toBe(true);
    expect(watcher.snapshotCreated().isNew(at('src/c.ts'))).toBe(false);
  });

  // An adapter that passes no watcher to fb.build never pays for the listing.
  it('lists nothing before the first snapshot, and counts a path changed before it as created', () => {
    const io = createMemoryIo()
      .setDir(dir)
      .setFile(path.join(dir, 'src/a.ts'), 'a')
      .setFile(path.join(dir, 'src/b.ts'), 'b');
    const readDir = vi.spyOn(io, 'readDir');
    const watcher = createNfWatcherCore(io, { dedupeReplays: false });
    watcher.addPaths(dir);
    io.setFile(path.join(dir, 'src/a.ts'), 'a, edited');
    io.emit(dir, 'src/a.ts');

    expect(readDir).not.toHaveBeenCalled();
    const snapshot = watcher.snapshotCreated();
    expect(snapshot.isNew(at('src/a.ts'))).toBe(true);
    expect(snapshot.isNew(at('src/b.ts'))).toBe(false);
  });

  it('forgets every create on close, and lists again at the next snapshot', async () => {
    const { watcher, write } = setup();

    write('src/c.ts');
    await watcher.close();
    watcher.addPaths(dir);

    expect(watcher.snapshotCreated().isNew(at('src/c.ts'))).toBe(false);
  });

  it('counts an edit to a tracked file as an edit', () => {
    const file = path.resolve('/proj/file.ts');
    const io = createMemoryIo().setFile(file, '');
    const watcher = createNfWatcherCore(io, { dedupeReplays: false });

    watcher.addPaths(file);
    emitFile(io, file);

    expect(watcher.snapshotCreated().isNew(posix(file))).toBe(false);
  });
});

describe('createNfWatcherCore: a watched folder that is replaced', () => {
  const dir = path.resolve('/proj/dist/ui');
  const at = (rel: string) => path.join(dir, rel);
  const CHECK = 300;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Counts the open watches, which io.emit alone does not show.
  const setup = (options: NfFileWatcherOptions = {}) => {
    const io = createMemoryIo().setFile(at('ui.mjs'), '1').setFile(at('lib/x.mjs'), '1');
    const open: string[] = [];
    const real = io.watch;
    io.watch = vi.fn<typeof real>((p, opts, onEvent) => {
      open.push(p);
      const handle = real(p, opts, onEvent);
      return {
        close: () => {
          open.splice(open.indexOf(p), 1);
          handle.close();
        },
      };
    });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const watcher = createNfWatcherCore(io, { dedupeReplays: false, ...options });
    const swap = (files: Record<string, string>) => {
      io.removeDir(dir);
      for (const [file, text] of Object.entries(files)) io.setFile(at(file), text);
    };
    const taken = () => {
      const files = [...watcher.get()].map(file => path.posix.relative(posix(dir), file)).sort();
      watcher.clear();
      return files;
    };
    return { io, open, warn, watcher, swap, taken };
  };

  it('reports what is in the new folder and the listed files it lacks', () => {
    const { watcher, swap, taken } = setup();
    watcher.addPaths(dir);
    watcher.snapshotCreated();

    swap({ 'ui.mjs': '2', 'lib/y.mjs': '2', 'new/z.mjs': '2', 'node_modules/dep/index.js': '' });
    vi.advanceTimersByTime(CHECK);

    expect(taken()).toEqual(['lib/x.mjs', 'lib/y.mjs', 'new/z.mjs', 'ui.mjs']);
    const { isNew } = watcher.snapshotCreated();
    const created = (file: string) => isNew(posix(at(file)));
    expect(['ui.mjs', 'lib/y.mjs', 'new/z.mjs'].map(created)).toEqual([false, true, true]);
    // Gone, so it counts as created when it comes back.
    expect(created('lib/x.mjs')).toBe(true);
    vi.advanceTimersByTime(CHECK * 5);
    expect(taken()).toEqual([]);
  });

  it('reports a folder it has not listed yet', () => {
    const { watcher, swap, taken } = setup();
    watcher.addPaths(dir);

    swap({ 'lib/y.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect(taken()).toEqual(['lib/y.mjs']);
  });

  it('reports only the tracked files of a folder watched for them', () => {
    const { io, watcher, swap, taken } = setup();
    io.setFile(at('old.mjs'), '1');
    watcher.addPaths([at('ui.mjs'), at('old.mjs')]);

    swap({ 'ui.mjs': '2', 'other.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect(taken()).toEqual(['old.mjs', 'ui.mjs']);
  });

  // As where inode numbers are not stable.
  it('reports a tracked file that is missing once, and again when it is back', async () => {
    const { io, watcher, swap, taken } = setup({ dedupeReplays: true });
    watcher.addPaths(at('ui.mjs'));
    const stat = io.stat;
    let ino = 0;
    io.stat = p => ({ ...stat(p)!, ino: ++ino });

    swap({ 'other.mjs': '2' });
    vi.advanceTimersByTime(CHECK);
    expect(taken()).toEqual(['ui.mjs']);
    // Reports in one event-loop turn are merged.
    await new Promise(done => setImmediate(done));
    vi.advanceTimersByTime(CHECK * 5);
    expect(taken()).toEqual([]);

    io.setFile(at('ui.mjs'), '2');
    vi.advanceTimersByTime(CHECK);
    expect(taken()).toEqual(['ui.mjs']);
  });

  it('sees a new folder that got the old inode', () => {
    const { io, watcher, taken } = setup();
    const stat = io.stat;
    let born = 1;
    io.stat = p => ({ ...stat(p)!, ino: 7, birthtimeMs: born });
    watcher.addPaths(dir);

    born = 2;
    vi.advanceTimersByTime(CHECK);

    expect(taken()).toEqual(['lib/x.mjs', 'ui.mjs']);
  });

  it.each([
    ['..', '/proj/dist/../dist/ui'],
    ['a double slash', '/proj/dist//ui'],
    ['a relative path', `./${path.relative(process.cwd(), dir)}`],
  ])('reports what is in a new folder that was added with %s', (_, added) => {
    for (const paths of [added, `${added}/ui.mjs`]) {
      const { watcher, swap } = setup();
      watcher.addPaths(paths);

      swap({ 'ui.mjs': '2' });
      vi.advanceTimersByTime(CHECK);

      expect([...watcher.get()].map(posix)).toContain(posix(at('ui.mjs')));
    }
  });

  it('closes the watch of a folder that is gone, and opens it once the folder is back', () => {
    const { io, open, warn, watcher, swap, taken } = setup();
    watcher.addPaths(dir);
    watcher.snapshotCreated();

    // As when the loop was busy: the check runs before any event of the deletion.
    io.removeDir(dir);
    vi.advanceTimersByTime(CHECK);
    expect(open).toEqual([]);
    expect(taken()).toEqual(['lib', 'lib/x.mjs', 'ui.mjs']);
    vi.advanceTimersByTime(CHECK * 5);
    expect(taken()).toEqual([]);

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK);
    expect(open).toEqual([dir]);
    expect(taken()).toEqual(['ui.mjs']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('watches a tracked file whose folder is gone when it is added', () => {
    const { io, open, warn, watcher, swap, taken } = setup();
    const working = io.watch;
    io.watch = (p, ...rest) => {
      if (!io.exists(p)) throw new Error('ENOENT');
      return working(p, ...rest);
    };
    io.removeDir(dir);
    watcher.addPaths(at('ui.mjs'));
    vi.advanceTimersByTime(CHECK * 2);
    expect(warn).toHaveBeenCalledTimes(1);

    swap({ 'ui.mjs': '1' });
    vi.advanceTimersByTime(CHECK);
    expect(open).toEqual([posix(dir)]);
    expect(taken()).toEqual(['ui.mjs']);
  });

  // The narrower one still works, so it must not go for one that does not.
  it.each([false, true])('keeps a watch when a wider one cannot be opened, poll: %s', poll => {
    const { io, open, watcher, taken } = setup();
    watcher.addPaths(dir);
    io.watch = () => {
      throw new Error('boom');
    };
    watcher.addPaths(path.dirname(dir), { poll });

    expect(open).toEqual([dir]);
    io.emit(dir, 'ui.mjs');
    expect(taken()).toEqual(['ui.mjs']);
  });

  it('keeps checking the other folders when one watch closes', () => {
    const { io, watcher, swap, taken } = setup();
    const nested = path.resolve('/proj/src/nested');
    io.setFile(path.join(nested, 'a.ts'), '1');
    watcher.addPaths([dir, nested, path.dirname(nested)]);

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect(taken()).toEqual(['ui.mjs']);
  });

  it('sees that the target of a symlinked folder is replaced', () => {
    const { io, watcher, swap } = setup();
    const link = path.resolve('/proj/link');
    io.setSymlink(link, dir);
    watcher.addPaths(link);

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect([...watcher.get()]).toEqual([posix(path.join(link, 'ui.mjs'))]);
  });

  it('reports nothing of the folders beside the replaced one', () => {
    const { io, watcher, swap } = setup();
    const others = ['/proj/dist/ui-kit/a.mjs', '/proj/src/a.ts'].map(file => path.resolve(file));
    for (const file of others) io.setFile(file, '1');
    watcher.addPaths([dir, at('ui.mjs'), ...others, path.resolve('/proj/src')]);
    watcher.snapshotCreated();

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect([...watcher.get()].filter(file => !file.startsWith(`${posix(dir)}/`))).toEqual([]);
  });

  it('leaves the tracked files under a replaced folder to their own watch', () => {
    const { io, watcher, swap, taken } = setup();
    watcher.addPaths([at('ui.mjs'), at('lib/x.mjs')]);
    const stat = io.stat;
    const lib = stat(at('lib'))!;
    swap({ 'ui.mjs': '2', 'lib/x.mjs': '1' });
    // Only the outer folder is another one.
    io.stat = p => (posix(p) === posix(at('lib')) ? lib : stat(p));

    vi.advanceTimersByTime(CHECK);

    expect(taken()).toEqual(['ui.mjs']);
  });

  it('checks every pollIntervalMs', () => {
    const { watcher, swap, taken } = setup({ pollIntervalMs: 1000 });
    watcher.addPaths(dir);

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(999);
    expect(taken()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(taken()).toEqual(['ui.mjs']);
  });

  it('closes the watch of a folder that became a file, without a warning', () => {
    const { io, open, warn, watcher, swap, taken } = setup();
    watcher.addPaths(at('ui.mjs'));

    io.removeDir(dir);
    io.setFile(dir, 'a file');
    vi.advanceTimersByTime(CHECK * 2);
    expect(open).toEqual([]);
    expect(taken()).toEqual(['ui.mjs']);
    expect(warn).not.toHaveBeenCalled();

    io.removeDir(dir);
    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK);
    expect(open).toEqual([posix(dir)]);
  });

  // Its files are listed when it is replaced, and must be forgotten when they go.
  it('reports a file that is gone from a folder under node_modules once', async () => {
    const { io, watcher } = setup();
    const linked = path.resolve('/proj/node_modules/ui');
    const file = path.join(linked, 'a.mjs');
    io.setFile(file, '1');
    watcher.addPaths(file);

    for (const reported of [[posix(file)], []]) {
      io.removeDir(linked);
      io.setDir(linked);
      vi.advanceTimersByTime(CHECK);
      expect([...watcher.get()]).toEqual(reported);
      watcher.clear();
    }
  });

  // An injected watch may share a handle between the watches of one folder.
  it('closes every replaced watch before it opens one', () => {
    const calls: string[] = [];
    const watch = vi.fn((_p: string, { recursive }: { recursive: boolean }) => {
      calls.push(`open ${recursive}`);
      return { close: () => void calls.push(`close ${recursive}`) };
    });
    const { watcher, swap } = setup({ watch });
    watcher.addPaths([dir, at('ui.mjs')]);
    calls.length = 0;

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect(calls).toEqual(['close true', 'close false', 'open true', 'open false']);
  });

  it('opens a watch that failed again, and warns once', () => {
    const handles: WatchHandle[] = [];
    const watch = vi.fn(() => {
      handles.push({ close: vi.fn() });
      return handles.at(-1)!;
    });
    const { warn, watcher, taken } = setup({ watch });
    watcher.addPaths(dir);

    for (const failures of [1, 2]) {
      handles.at(-1)!.failed = true;
      vi.advanceTimersByTime(CHECK * 3);
      expect(watch).toHaveBeenCalledTimes(failures + 1);
      expect(taken()).toEqual(['lib/x.mjs', 'ui.mjs']);
    }
    expect(handles.map(({ close }) => vi.mocked(close).mock.calls.length)).toEqual([1, 1, 0]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps trying when the new folder cannot be watched, and warns once', () => {
    const { io, open, warn, watcher, swap, taken } = setup();
    watcher.addPaths(dir);
    const working = io.watch;
    io.watch = () => {
      throw new Error('boom');
    };

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK * 5);
    expect(taken()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);

    io.watch = working;
    vi.advanceTimersByTime(CHECK);
    expect(open).toEqual([dir]);
    expect(taken()).toEqual(['ui.mjs']);
  });

  it('leaves a polled folder to its poll', () => {
    const { io, watcher, swap } = setup();
    watcher.addPaths(dir, { poll: true });

    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK * 2);

    expect(io.watch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops when a listener closes it during the report', () => {
    const onChange = vi.fn(() => void watcher.close());
    const { open, watcher, swap } = setup({ onChange });
    watcher.addPaths([dir, at('ui.mjs')]);

    swap({ 'ui.mjs': '2', 'lib/x.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(open).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('checks with one timer, which close() stops and a later addPaths() starts again', async () => {
    const { watcher, swap, taken } = setup();
    watcher.addPaths([dir, at('ui.mjs')]);
    expect(vi.getTimerCount()).toBe(1);
    await watcher.close();
    expect(vi.getTimerCount()).toBe(0);

    watcher.addPaths(dir);
    swap({ 'ui.mjs': '2' });
    vi.advanceTimersByTime(CHECK);

    expect(taken()).toEqual(['ui.mjs']);
  });
});

describe('syncNfFileWatcher', () => {
  const collect = (inputs: Iterable<string>, linkedDirs?: string[]): string[] => {
    const added: string[] = [];
    const watcher = {
      addPaths: (p: string | readonly string[]) =>
        added.push(...(typeof p === 'string' ? [p] : [...p])),
    } as never;
    syncNfFileWatcher(watcher, inputs, linkedDirs);
    return added;
  };

  // fb.inputs: the paths the adapter reported, node_modules left out.
  it('adds the inputs outside node_modules to the watcher', () => {
    expect(collect(['/proj/a.ts', '/proj/node_modules/x/index.js'])).toEqual(['/proj/a.ts']);
  });

  it('adds linked shared dirs alongside the filtered inputs', () => {
    expect(collect(['/proj/a.ts', '/proj/node_modules/x/index.js'], ['/dev/lib/dist'])).toEqual([
      '/proj/a.ts',
      '/dev/lib/dist',
    ]);
  });

  it('reads any iterable of paths', () => {
    expect(collect(new Set(['/proj/a.ts']))).toEqual(['/proj/a.ts']);
    expect(
      collect(
        (function* () {
          yield '/proj/a.ts';
        })()
      )
    ).toEqual(['/proj/a.ts']);
  });
});
