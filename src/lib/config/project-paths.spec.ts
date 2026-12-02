import { afterEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import { cwd } from 'process';
import { findAliasFileCore, inferProjectPathCore, resolveTsConfigCore } from './project-paths.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { usePackageJson, useWorkspace } from './configuration-context.js';

const ROOT = cwd();

// core#149: shared mappings come from the tsconfig the build compiles with.
describe('resolveTsConfigCore', () => {
  const WS = path.resolve('/ws');

  it('resolves a relative tsConfig against the workspace root', () => {
    const file = path.join(WS, 'apps/shell/tsconfig.federation.json');
    const io = createMemoryIo().setFile(file, '{}');

    expect(resolveTsConfigCore(io, WS, 'apps/shell/tsconfig.federation.json')).toBe(file);
  });

  it('keeps an absolute tsConfig', () => {
    const abs = path.resolve('/elsewhere/tsconfig.app.json');
    const io = createMemoryIo().setFile(abs, '{}');

    expect(resolveTsConfigCore(io, WS, abs)).toBe(abs);
  });

  // pathsBasePath, and with it every mapping path, descends from this path, so it has to carry
  // the disk spelling the reachability scan compares against.
  it('returns the on-disk spelling', () => {
    const asked = path.join(WS, 'Apps/Shell/tsconfig.app.json');
    const disk = path.join(WS, 'apps/shell/tsconfig.app.json');
    const io = createMemoryIo().setFile(asked, '{}').setDiskCase(asked, disk);

    expect(resolveTsConfigCore(io, WS, 'Apps/Shell/tsconfig.app.json')).toBe(disk);
  });

  // A tsconfig that resolves only against cwd is not read either.
  it('throws naming the resolved path when the file does not exist', () => {
    const io = createMemoryIo().setFile(path.join(ROOT, 'tsconfig.app.json'), '{}');

    expect(() => resolveTsConfigCore(io, WS, 'tsconfig.app.json')).toThrow(
      `The tsconfig 'tsconfig.app.json' resolves to ${path.join(WS, 'tsconfig.app.json')}, ` +
        'which does not exist.'
    );
  });
});

// cwd is the real one here, ROOT; WS stands for a workspace root elsewhere.
describe('findAliasFileCore', () => {
  const WS = path.resolve('/elsewhere/ws');
  const at =
    (folder: string, ...files: string[]) =>
    (io: MemoryIo) =>
      files.reduce((acc, file) => acc.setFile(path.join(folder, file), '{}'), io);
  const io = (...layouts: ((io: MemoryIo) => MemoryIo)[]) =>
    layouts.reduce((acc, layout) => layout(acc), createMemoryIo());

  it('prefers tsconfig.base.json next to the package.json', () => {
    const files = io(at(WS, 'package.json', 'tsconfig.base.json', 'tsconfig.json'));
    expect(findAliasFileCore(files, WS)).toBe(path.join(WS, 'tsconfig.base.json'));
  });

  it('falls back to tsconfig.json when no base config exists', () => {
    const files = io(at(WS, 'package.json', 'tsconfig.json'));
    expect(findAliasFileCore(files, WS)).toBe(path.join(WS, 'tsconfig.json'));
  });

  it('reads the workspace root before cwd, folder first', () => {
    const files = io(
      at(WS, 'package.json', 'tsconfig.json'),
      at(ROOT, 'package.json', 'tsconfig.base.json')
    );
    expect(findAliasFileCore(files, WS)).toBe(path.join(WS, 'tsconfig.json'));
  });

  it('walks up from the workspace root to the nearest package.json', () => {
    const files = io(at(WS, 'package.json', 'tsconfig.json'));
    expect(findAliasFileCore(files, path.join(WS, 'apps/shell'))).toBe(
      path.join(WS, 'tsconfig.json')
    );
  });

  // An unrelated package.json above the workspace root (a home dir) has no tsconfig next to it.
  it('reads cwd when the workspace root has none', () => {
    const files = io(at(WS, 'package.json'), at(ROOT, 'package.json', 'tsconfig.json'));
    expect(findAliasFileCore(files, WS)).toBe(path.join(ROOT, 'tsconfig.json'));
  });

  // A remote without TypeScript has no aliases to share, and must still build.
  it('answers none without a tsconfig next to either package.json', () => {
    expect(findAliasFileCore(io(at(WS, 'package.json'), at(ROOT, 'package.json')), WS)).toBeNull();
  });

  it('answers none without a package.json above either folder', () => {
    expect(findAliasFileCore(io(at(WS, 'tsconfig.json')), WS)).toBeNull();
  });

  // The mirror image of the Nx case bug: cwd() is the mis-cased side. The returned path
  // seeds every sharedMappings key, so it has to agree with the workspace root.
  it('returns the on-disk spelling when cwd() is mis-cased', () => {
    const disk = path.join(path.dirname(ROOT), path.basename(ROOT).toUpperCase());
    const files = io(at(disk, 'package.json', 'tsconfig.base.json')).setDiskCase(ROOT, disk);

    expect(findAliasFileCore(files, WS)).toBe(path.join(disk, 'tsconfig.base.json'));
  });
});

// core#251: a relative projectPath reads the same package.json whichever directory the build starts in.
describe('inferProjectPathCore', () => {
  const WS = path.resolve('/ws');
  const io = createMemoryIo();

  afterEach(() => {
    useWorkspace('');
    usePackageJson(undefined);
  });

  it('resolves a relative path against the workspace root', () => {
    useWorkspace(WS, io);
    expect(inferProjectPathCore(io, 'apps/shell')).toBe(path.join(WS, 'apps/shell'));
  });

  it('resolves a relative path against cwd without a workspace root', () => {
    expect(inferProjectPathCore(io, 'apps/shell')).toBe(path.join(ROOT, 'apps/shell'));
  });

  it('keeps an absolute path, normalized', () => {
    useWorkspace(WS, io);
    const abs = path.resolve('/elsewhere/app');
    const unnormalized = [abs, 'x', '..', ''].join(path.sep);
    expect(inferProjectPathCore(io, unnormalized)).toBe(abs);
  });

  // Every other branch returns an on-disk spelling; an explicit path must agree with them.
  it('returns the on-disk spelling of an explicit path', () => {
    const misCased = path.resolve('/drive/ws/app');
    const onDisk = path.resolve('/DRIVE/ws/app');
    const cased = createMemoryIo().setDiskCase(misCased, onDisk);
    expect(inferProjectPathCore(cased, misCased)).toBe(onDisk);
  });

  it('falls back to the package.json folder, then the workspace root, then cwd', () => {
    expect(inferProjectPathCore(io, undefined)).toBe(ROOT);
    useWorkspace(WS, io);
    expect(inferProjectPathCore(io, '')).toBe(WS);
    usePackageJson(path.join(WS, 'apps/shell/package.json'));
    expect(inferProjectPathCore(io, undefined)).toBe(path.join(WS, 'apps/shell'));
  });

  // An explicit path names a folder in the workspace, not one next to the build's package.json.
  it('resolves an explicit path against the workspace root, not the package.json folder', () => {
    useWorkspace(WS, io);
    usePackageJson(path.join(WS, 'apps/shell/package.json'));
    expect(inferProjectPathCore(io, 'libs/x')).toBe(path.join(WS, 'libs/x'));
  });
});
