import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { cwd } from 'process';
import { resolveTsConfigCore } from './project-paths.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';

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

  // The base folder of the aliases, and with it every aliased path, descends from this path, so it
  // has to carry the disk spelling the walk compares against.
  it('returns the on-disk spelling', () => {
    const asked = path.join(WS, 'Apps/Shell/tsconfig.app.json');
    const disk = path.join(WS, 'apps/shell/tsconfig.app.json');
    const io = createMemoryIo().setFile(asked, '{}').setDiskCase(asked, disk);

    expect(resolveTsConfigCore(io, WS, 'Apps/Shell/tsconfig.app.json')).toBe(disk);
  });

  // A tsconfig that resolves only against cwd is not read either.
  it('throws naming the resolved path when the file does not exist', () => {
    const io = createMemoryIo().setFile(path.join(cwd(), 'tsconfig.app.json'), '{}');

    expect(() => resolveTsConfigCore(io, WS, 'tsconfig.app.json')).toThrow(
      `The tsconfig 'tsconfig.app.json' resolves to ${path.join(WS, 'tsconfig.app.json')}, ` +
        'which does not exist.'
    );
  });
});
