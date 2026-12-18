import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../utils/logger.js';
import * as path from 'path';
import { cwd } from 'process';
import {
  findMappingsTsConfigCore,
  findRootTsConfigJsonCore,
  inferProjectPathCore,
  readProjectVersionCore,
} from './project-paths.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { usePackageJson, useTsConfig, useWorkspace } from './configuration-context.js';

const ROOT = cwd();

describe('findRootTsConfigJsonCore', () => {
  const withPackageJson = () => createMemoryIo().setFile(path.join(ROOT, 'package.json'), '{}');

  it('prefers tsconfig.base.json when both exist', () => {
    const io = withPackageJson()
      .setFile(path.join(ROOT, 'tsconfig.base.json'), '{}')
      .setFile(path.join(ROOT, 'tsconfig.json'), '{}');
    expect(findRootTsConfigJsonCore(io)).toBe(path.join(ROOT, 'tsconfig.base.json'));
  });

  it('falls back to tsconfig.json when no base config exists', () => {
    const io = withPackageJson().setFile(path.join(ROOT, 'tsconfig.json'), '{}');
    expect(findRootTsConfigJsonCore(io)).toBe(path.join(ROOT, 'tsconfig.json'));
  });

  it('throws when neither config is present', () => {
    expect(() => findRootTsConfigJsonCore(withPackageJson())).toThrow(/Neither a tsconfig/);
  });

  // The mirror image of the Nx case bug: cwd() is the mis-cased side. The returned path
  // seeds every sharedMappings key, so it has to agree with the workspace root.
  it('returns the on-disk spelling when cwd() is mis-cased', () => {
    const disk = path.join(path.dirname(ROOT), path.basename(ROOT).toUpperCase());
    const io = createMemoryIo()
      .setDiskCase(ROOT, disk)
      .setFile(path.join(disk, 'package.json'), '{}')
      .setFile(path.join(disk, 'tsconfig.base.json'), '{}');

    expect(findRootTsConfigJsonCore(io)).toBe(path.join(disk, 'tsconfig.base.json'));
  });

  // core#156: a build run from outside the workspace. The workspace root is set by
  // normalizeFederationOptions before the config (and so this lookup) is evaluated.
  describe('with a workspace root in the context', () => {
    const WS = path.resolve('/elsewhere/ws');

    afterEach(() => {
      useWorkspace('');
      usePackageJson(undefined);
    });

    it('falls back to workspaceRoot when no package.json is above cwd', () => {
      const io = createMemoryIo()
        .setFile(path.join(WS, 'package.json'), '{}')
        .setFile(path.join(WS, 'tsconfig.json'), '{}');
      useWorkspace(WS, io);

      expect(findRootTsConfigJsonCore(io)).toBe(path.join(WS, 'tsconfig.json'));
    });

    // An unrelated package.json above cwd (a home dir) has no tsconfig next to it.
    it('falls back to workspaceRoot when the package.json above cwd has no tsconfig', () => {
      const io = withPackageJson()
        .setFile(path.join(WS, 'package.json'), '{}')
        .setFile(path.join(WS, 'tsconfig.json'), '{}');
      useWorkspace(WS, io);

      expect(findRootTsConfigJsonCore(io)).toBe(path.join(WS, 'tsconfig.json'));
    });

    // A monorepo root's tsconfig.base.json carries the paths; a subproject's tsconfig.json may
    // not extend it, so the cwd resolution must not move.
    it('keeps the tsconfig found from cwd', () => {
      const io = withPackageJson()
        .setFile(path.join(ROOT, 'tsconfig.base.json'), '{}')
        .setFile(path.join(WS, 'package.json'), '{}')
        .setFile(path.join(WS, 'tsconfig.json'), '{}');
      useWorkspace(WS, io);

      expect(findRootTsConfigJsonCore(io)).toBe(path.join(ROOT, 'tsconfig.base.json'));
    });

    // The deprecated export keeps its v4 errors, while the mappings lookup answers none here.
    it('names the missing package.json when cwd has no tsconfig and workspaceRoot no package.json', () => {
      const io = withPackageJson();
      useWorkspace(WS, io);

      expect(() => findRootTsConfigJsonCore(io)).toThrow(/no package.json found/);
    });

    it('throws when workspaceRoot has no tsconfig either', () => {
      const io = createMemoryIo().setFile(path.join(WS, 'package.json'), '{}');
      useWorkspace(WS, io);

      expect(() => findRootTsConfigJsonCore(io)).toThrow(/Neither a tsconfig/);
    });
  });

  it('rethrows the cwd error without a workspace root in the context', () => {
    expect(() => findRootTsConfigJsonCore(createMemoryIo())).toThrow(/no package.json found/);
  });
});

// core#149: shared mappings come from the tsconfig the build compiles with.
describe('findMappingsTsConfigCore', () => {
  const WS = path.resolve('/ws');

  afterEach(() => {
    useWorkspace('');
    usePackageJson(undefined);
    useTsConfig(undefined);
  });

  it('resolves the build tsconfig against the workspace root', () => {
    const io = createMemoryIo().setFile(path.join(WS, 'apps/shell/tsconfig.federation.json'), '{}');
    useWorkspace(WS, io);
    useTsConfig('apps/shell/tsconfig.federation.json');

    expect(findMappingsTsConfigCore(io)).toBe(path.join(WS, 'apps/shell/tsconfig.federation.json'));
  });

  it('keeps an absolute build tsconfig', () => {
    const abs = path.resolve('/elsewhere/tsconfig.app.json');
    const io = createMemoryIo().setFile(abs, '{}');
    useWorkspace(WS, io);
    useTsConfig(abs);

    expect(findMappingsTsConfigCore(io)).toBe(abs);
  });

  // tsConfigPath is the adapter's to resolve; one that resolves it against cwd still works.
  it('falls back to resolving the build tsconfig against cwd', () => {
    const io = createMemoryIo().setFile(path.join(ROOT, 'tsconfig.app.json'), '{}');
    useWorkspace(WS, io);
    useTsConfig('tsconfig.app.json');

    expect(findMappingsTsConfigCore(io)).toBe(path.join(ROOT, 'tsconfig.app.json'));
  });

  // Before core#149 the build tsconfig was never read, so a stale or wrong one must not start
  // failing builds: warn and read the root tsconfig, as before.
  it('warns and falls back to the root tsconfig when the build tsconfig does not exist', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile(path.join(ROOT, 'package.json'), '{}')
      .setFile(path.join(ROOT, 'tsconfig.json'), '{}');
    useWorkspace(WS, io);
    useTsConfig('apps/shell/tsconfig.federation.json');

    expect(findMappingsTsConfigCore(io)).toBe(path.join(ROOT, 'tsconfig.json'));
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/tsconfig\.federation\.json" does not exist/);
    warn.mockRestore();
  });

  // A remote without TypeScript has no aliases to share, and must still build.
  it('warns once and answers none when neither the build nor a root tsconfig exists', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo().setFile(path.join(ROOT, 'package.json'), '{}');
    useWorkspace(WS, io);
    useTsConfig('apps/shell/tsconfig.federation.json');

    expect(findMappingsTsConfigCore(io)).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/; no shared mappings\.$/);
    warn.mockRestore();
  });

  // pathsBasePath, and with it every mapping path, descends from this path, so it has to carry
  // the disk spelling the reachability scan compares against.
  it('returns the on-disk spelling of the build tsconfig', () => {
    const asked = path.join(WS, 'Apps/Shell/tsconfig.app.json');
    const disk = path.join(WS, 'apps/shell/tsconfig.app.json');
    const io = createMemoryIo().setFile(asked, '{}').setDiskCase(asked, disk);
    useWorkspace(WS, io);
    useTsConfig('Apps/Shell/tsconfig.app.json');

    expect(findMappingsTsConfigCore(io)).toBe(disk);
  });

  it('answers none without any tsconfig', () => {
    const io = createMemoryIo().setFile(path.join(ROOT, 'package.json'), '{}');

    expect(findMappingsTsConfigCore(io)).toBeUndefined();
  });

  it('falls back to the root tsconfig without a build tsconfig', () => {
    const io = createMemoryIo()
      .setFile(path.join(ROOT, 'package.json'), '{}')
      .setFile(path.join(ROOT, 'tsconfig.json'), '{}');

    expect(findMappingsTsConfigCore(io)).toBe(path.join(ROOT, 'tsconfig.json'));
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

describe('readProjectVersionCore', () => {
  const WS = path.resolve('/ws');

  afterEach(() => {
    useWorkspace('');
    usePackageJson(undefined);
    vi.restoreAllMocks();
  });

  it('reads the version of the package.json the build names', () => {
    const io = createMemoryIo()
      .setFile(path.join(WS, 'package.json'), '{"version":"1.0.0"}')
      .setFile(path.join(WS, 'apps/shell/package.json'), '{"version":"2.3.4"}');
    useWorkspace(WS, io);
    usePackageJson(path.join(WS, 'apps/shell/package.json'));
    expect(readProjectVersionCore(io)).toBe('2.3.4');
  });

  it('falls back to the workspace package.json', () => {
    const io = createMemoryIo().setFile(path.join(WS, 'package.json'), '{"version":"1.0.0"}');
    useWorkspace(WS, io);
    expect(readProjectVersionCore(io)).toBe('1.0.0');
  });

  it('warns and returns undefined without a version', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo().setFile(path.join(WS, 'package.json'), '{}');
    useWorkspace(WS, io);
    expect(readProjectVersionCore(io)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(path.join(WS, 'package.json')));
  });
});
