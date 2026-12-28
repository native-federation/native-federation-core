import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nodeIo } from './node-io-adapter.js';

vi.mock('fs', async original => {
  const actual = await original<typeof fs>();
  return { ...actual, watch: vi.fn(actual.watch) };
});

describe('nodeIo', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nf-io-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['file', 'a file'],
    ['folder', 'a folder'],
    ['file-link', 'a file'],
    ['folder-link', 'a folder'],
    ['missing', 'neither'],
    ['file/below', 'neither'],
    ['loop', 'neither'],
  ])('answers what %s is', (name, kind) => {
    fs.writeFileSync(path.join(root, 'file'), '');
    fs.mkdirSync(path.join(root, 'folder'));
    for (const [link, target] of [
      ['file-link', 'file'],
      ['folder-link', 'folder'],
      ['loop', 'loop'],
    ]) {
      fs.symlinkSync(path.join(root, target!), path.join(root, link!));
    }
    expect(nodeIo.isFile(path.join(root, name))).toBe(kind === 'a file');
    expect(nodeIo.isDirectory(path.join(root, name))).toBe(kind === 'a folder');
  });

  describe('realpath', () => {
    it('resolves a symlink to its target', () => {
      const target = path.join(root, 'target');
      const link = path.join(root, 'link');
      fs.mkdirSync(target);
      fs.symlinkSync(target, link, 'dir');

      expect(nodeIo.realpath(link)).toBe(fs.realpathSync(target));
    });

    it('returns the input unchanged when the path does not exist', () => {
      const missing = path.join(root, 'nope');
      expect(nodeIo.realpath(missing)).toBe(missing);
    });
  });

  describe('realpathNative', () => {
    it('resolves a symlink to its target', () => {
      const target = path.join(root, 'target');
      const link = path.join(root, 'link');
      fs.mkdirSync(target);
      fs.symlinkSync(target, link, 'dir');

      expect(nodeIo.realpathNative(link)).toBe(fs.realpathSync.native(target));
    });

    it('returns the input unchanged when the path does not exist', () => {
      const missing = path.join(root, 'nope');
      expect(nodeIo.realpathNative(missing)).toBe(missing);
    });
  });

  describe('stat', () => {
    it('flags a symlink without following it', () => {
      const target = path.join(root, 'target');
      const link = path.join(root, 'link');
      fs.mkdirSync(target);
      fs.symlinkSync(target, link, 'dir');

      expect(nodeIo.stat(link)?.isSymbolicLink).toBe(true);
      expect(nodeIo.stat(target)?.isSymbolicLink).toBe(false);
    });

    it('returns null on ENOENT', () => {
      expect(nodeIo.stat(path.join(root, 'nope'))).toBeNull();
    });

    it('tells which folder is at a path', () => {
      const { ino, birthtimeMs } = fs.statSync(root);
      expect(nodeIo.stat(root)).toMatchObject({ ino, birthtimeMs });
    });
  });

  describe('removeDir', () => {
    it('removes nested content', () => {
      const dir = path.join(root, 'bundle');
      fs.mkdirSync(path.join(dir, '.nf-cjs-entries'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.nf-cjs-entries', 'e.js'), '');
      fs.writeFileSync(path.join(dir, 'a.js'), '');

      nodeIo.removeDir(dir);

      expect(fs.existsSync(dir)).toBe(false);
    });

    it('ignores a missing directory', () => {
      expect(() => nodeIo.removeDir(path.join(root, 'nope'))).not.toThrow();
    });
  });

  // Pins the glob semantics expand-mappings and resolve-wildcard-keys rely on, and that
  // createMemoryIo mimics.
  describe('globFiles', () => {
    const touch = (rel: string) => {
      const file = path.join(root, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '');
    };
    const glob = (pattern: string, ignore?: string[]) =>
      nodeIo.globFiles(pattern, { cwd: root, ignore }).sort();

    it('returns files at any depth as posix paths relative to cwd', () => {
      touch('libs/ui/index.ts');
      touch('libs/ui/deep/a/b/index.ts');

      expect(glob('libs/**/*')).toEqual(['libs/ui/deep/a/b/index.ts', 'libs/ui/index.ts']);
    });

    it('never returns directories, even when the pattern names one', () => {
      touch('libs/ui/index.ts');

      // A library that expands directories (tinyglobby's default) would return index.ts here.
      expect(glob('libs/ui')).toEqual([]);
      expect(glob('libs/*')).toEqual([]);
    });

    it('honours node_modules ignores', () => {
      touch('libs/ui/index.ts');
      touch('libs/ui/node_modules/lodash/index.ts');

      expect(glob('libs/**/*', ['**/node_modules/**'])).toEqual(['libs/ui/index.ts']);
    });

    it('skips dotfiles and dot directories', () => {
      touch('libs/ui/index.ts');
      touch('libs/ui/.cache/index.ts');
      touch('libs/ui/.eslintrc.ts');

      expect(glob('libs/**/*')).toEqual(['libs/ui/index.ts']);
    });

    it('follows symlinked directories', () => {
      touch('packages/button/index.ts');
      fs.mkdirSync(path.join(root, 'libs'));
      fs.symlinkSync(path.join(root, 'packages/button'), path.join(root, 'libs/button'), 'dir');

      expect(glob('libs/**/*')).toEqual(['libs/button/index.ts']);
    });

    it("treats a mid-segment '**' as a single-segment wildcard", () => {
      // The same rule createMemoryIo's matcher enforces; see path-patterns.spec.ts.
      touch('libs/ui-button/index.ts');

      expect(glob('libs/ui-**')).toEqual([]);
      expect(glob('libs/ui-**/index.ts')).toEqual(['libs/ui-button/index.ts']);
    });
  });

  // An error nobody listens to ends the process, so the run itself fails without the listener.
  it('marks a watch that ended with an error', async () => {
    const watch = vi.mocked(fs.watch);
    const handle = nodeIo.watch(root, { recursive: false }, () => {});
    const watcher = watch.mock.results.at(-1)!.value as fs.FSWatcher;
    expect(handle.failed).toBeFalsy();

    watcher.emit('error', new Error('EPERM'));
    handle.close();

    expect(handle.failed).toBe(true);
  });

  describe('watch (poll)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('detects an atomic rewrite that changes the inode', () => {
      const file = path.join(root, 'a.js');
      fs.writeFileSync(file, 'v1');

      const seen: (string | null)[] = [];
      const handle = nodeIo.watch(root, { recursive: true, poll: { intervalMs: 100 } }, f =>
        seen.push(f)
      );

      // Atomic replace: write a temp file and rename over the original (new inode).
      const tmp = path.join(root, 'a.js.tmp');
      fs.writeFileSync(tmp, 'v2');
      fs.renameSync(tmp, file);

      vi.advanceTimersByTime(100);
      handle.close();

      expect(seen).toContain('a.js');
    });

    // Only the inode differs here: same size and the old mtime restored (`cp -p`, `rsync -a`).
    // With mtime alone this is missed every time, not only within one clock tick.
    it('detects a same-size atomic replace that keeps the old mtime', () => {
      const file = path.join(root, 'a.js');
      fs.writeFileSync(file, 'v1');
      // A whole-second time, so utimes reproduces it exactly: a sub-ms mtime it cannot restore
      // would make the mtime differ after all.
      const old = new Date('2020-01-01T00:00:00Z');
      fs.utimesSync(file, old, old);

      const seen: (string | null)[] = [];
      const handle = nodeIo.watch(root, { recursive: true, poll: { intervalMs: 100 } }, f =>
        seen.push(f)
      );

      const tmp = path.join(root, 'a.js.tmp');
      fs.writeFileSync(tmp, 'v2');
      fs.utimesSync(tmp, old, old);
      fs.renameSync(tmp, file);

      vi.advanceTimersByTime(100);
      handle.close();

      expect(fs.statSync(file).mtimeMs).toBe(old.getTime());
      expect(seen).toContain('a.js');
    });

    // `npm link` points at the package root, so the linked lib's own installed deps sit
    // inside the polled dir; walking them every 300ms is what starves the loop.
    it('does not descend into the linked package own node_modules', () => {
      fs.writeFileSync(path.join(root, 'index.js'), 'v1');
      fs.mkdirSync(path.join(root, 'node_modules', 'dep'), { recursive: true });
      const vendored = path.join(root, 'node_modules', 'dep', 'index.js');
      fs.writeFileSync(vendored, 'v1');

      const seen: (string | null)[] = [];
      const handle = nodeIo.watch(root, { recursive: true, poll: { intervalMs: 100 } }, f =>
        seen.push(f)
      );

      fs.writeFileSync(vendored, 'v2-changed');
      vi.advanceTimersByTime(100);

      expect(seen).toEqual([]);

      // the package's own files are still watched
      fs.writeFileSync(path.join(root, 'index.js'), 'v2-changed');
      vi.advanceTimersByTime(100);
      handle.close();

      expect(seen).toContain('index.js');
    });
  });
});
