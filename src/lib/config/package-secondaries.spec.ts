import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { listSecondaries, normalizeSecondaries } from './package-secondaries.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { logger } from '../utils/logger.js';
import type { SecondariesConfig } from '../domain/config/dependency-config.contract.js';

const LIB = path.resolve('/ws/node_modules/lib');
const PKG = path.join(LIB, 'package.json');

afterEach(() => vi.restoreAllMocks());

// Only the files named exist, so a wildcard export lists exactly them.
function lib(manifest: Record<string, unknown>, files: string[] = []): MemoryIo {
  const io = createMemoryIo().setFile(
    PKG,
    JSON.stringify({ name: 'lib', version: '1.0.0', ...manifest })
  );
  for (const file of files) io.setFile(path.join(LIB, file), '');
  return io;
}

const list = (
  io: MemoryIo,
  secondaries: SecondariesConfig = {},
  platform: 'browser' | 'node' = 'browser'
) =>
  listSecondaries('lib', PKG, normalizeSecondaries('lib', secondaries), {
    io,
    repo: createPackageJsonRepository(io),
    platform,
  });

// The shape of @angular/common: explicit entry points and a wildcard for the locales.
const angularCommon = () =>
  lib(
    {
      exports: {
        '.': { default: './fesm2022/common.mjs' },
        './http': { default: './fesm2022/http.mjs' },
        './testing': { default: './fesm2022/testing.mjs' },
        './upgrade': { default: './fesm2022/upgrade.mjs' },
        './locales/global/*': { default: './locales/global/*.js' },
        './locales/*': { default: './locales/*.mjs' },
        './package.json': { default: './package.json' },
      },
    },
    ['locales/de.mjs', 'locales/fr.mjs', 'locales/extra/en-GB.mjs', 'locales/global/de.js']
  );

describe('normalizeSecondaries', () => {
  it('defaults to prune: true, glob: false, nothing included or excluded', () => {
    expect(normalizeSecondaries('lib', undefined)).toEqual({
      prune: true,
      glob: false,
      include: [],
      exclude: [],
    });
  });

  it("writes paths without './', and './' as '.'", () => {
    expect(
      normalizeSecondaries('lib', {
        include: ['./locales/fr', 'locales/de', './'],
        exclude: ['./x'],
      })
    ).toMatchObject({ include: ['locales/fr', 'locales/de', '.'], exclude: ['x'] });
  });

  it.each([
    [false],
    [true],
    ['locales'],
    [[]],
    [null],
    [{ keepAll: true }],
    [{ skip: ['testing'] }],
    [{ resolveGlob: true }],
    [{ include: 'locales/de' }],
    [{ exclude: [1] }],
    // A string is truthy, so 'false' would silently mean prune.
    [{ prune: 'false' }],
    [{ glob: 'no' }],
  ])('throws for secondaries: %j', secondaries => {
    expect(() => normalizeSecondaries('lib', secondaries as SecondariesConfig)).toThrow(
      "Shared package 'lib' sets secondaries"
    );
  });
});

describe('listSecondaries', () => {
  it('lists the main entry and every explicit exports key that names a script', () => {
    expect(list(angularCommon())).toEqual(['.', 'http', 'testing', 'upgrade']);
  });

  it('lists only the main entry of a package without exports, and crawls nothing', () => {
    const io = lib({ main: 'index.js' }, ['sub/package.json', 'sub/index.js']);

    expect(list(io)).toEqual(['.']);
  });

  it('glob: lists the scripts under each wildcard export, sorted, keeping the suffix', () => {
    const io = lib({ exports: { '.': './index.js', './components/*': './components/*' } }, [
      'components/icon.mjs',
      'components/button.js',
      'components/styles.css',
    ]);

    expect(list(io, { glob: true })).toEqual(['.', 'components/button.js', 'components/icon.mjs']);
  });

  it('glob: lists the locales of @angular/common too', () => {
    expect(list(angularCommon(), { glob: true })).toEqual([
      '.',
      'http',
      'testing',
      'upgrade',
      'locales/global/de',
      'locales/de',
      'locales/extra/en-GB',
      'locales/fr',
    ]);
  });

  it("include: ['*'] matches the explicit keys and leaves a wildcard export alone", () => {
    expect(list(angularCommon(), { include: ['*'] })).toEqual(['.', 'http', 'testing', 'upgrade']);
  });

  it('include: a pattern lists nothing, so a wildcard export stays unlisted without glob', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(list(angularCommon(), { include: ['locales/*'] })).toEqual([
      '.',
      'http',
      'testing',
      'upgrade',
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('glob: true lists the files'));
  });

  // The include does not narrow what glob lists; it marks what matches as published unreached.
  it('include: with glob: true, a pattern matches the files glob lists', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(list(angularCommon(), { glob: true, include: ['locales/*'] })).toEqual([
      '.',
      'http',
      'testing',
      'upgrade',
      'locales/global/de',
      'locales/de',
      'locales/extra/en-GB',
      'locales/fr',
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('include: a pattern that only a wildcard export could match lists nothing', () => {
    expect(list(angularCommon(), { include: ['loc*'] })).toEqual([
      '.',
      'http',
      'testing',
      'upgrade',
    ]);
  });

  it('include: an exact path through a wildcard export whose file exists', () => {
    expect(list(angularCommon(), { include: ['./locales/de'] })).toContain('locales/de');
  });

  it('include: throws for an exact path that does not resolve', () => {
    expect(() => list(angularCommon(), { include: ['locales/xx'] })).toThrow(
      `secondaries.include of 'lib' names 'locales/xx', which does not resolve in ${PKG}.`
    );
  });

  it('include: throws for an exact path the exports do not export', () => {
    expect(() => list(angularCommon(), { include: ['private'] })).toThrow(
      "secondaries.include of 'lib' names 'private'"
    );
  });

  it('include: throws for a file the exports leave out', () => {
    const io = lib({ exports: { '.': './index.js' } }, ['internal/x.js']);

    expect(() => list(io, { include: ['internal/x'] })).toThrow(
      "secondaries.include of 'lib' names 'internal/x'"
    );
  });

  it('include: takes any file of a package without exports, as Node does', () => {
    const io = lib({ main: 'index.js' }, ['internal/x.js', 'sub/index.js']);

    expect(list(io, { include: ['internal/x', 'internal/x.js', 'sub'] })).toEqual([
      '.',
      'internal/x',
      'internal/x.js',
      'sub',
    ]);
  });

  it('include: takes a folder whose package.json names main without its extension', () => {
    const io = lib({}, ['sub/main.js']).setFile(
      path.join(LIB, 'sub/package.json'),
      JSON.stringify({ main: './main' })
    );

    expect(list(io, { include: ['sub'] })).toEqual(['.', 'sub']);
  });

  it('include: a pattern that matches nothing warns', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(list(angularCommon(), { include: ['nothing/*'] })).toEqual([
      '.',
      'http',
      'testing',
      'upgrade',
    ]);
    expect(warn).toHaveBeenCalledWith(
      "secondaries.include of 'lib' has 'nothing/*', which matches no listed entry point " +
        '(glob: true lists the files under a wildcard export).'
    );
  });

  // A pattern sees every exact path, wherever it is written.
  it.each([[['loc*', 'locales/de']], [['locales/de', 'loc*']]])(
    'include: %j matches the exact path whatever the order, without a note',
    include => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      expect(list(angularCommon(), { include })).toEqual([
        '.',
        'http',
        'testing',
        'upgrade',
        'locales/de',
      ]);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it('exclude wins over include and glob, also within one object', () => {
    expect(
      list(angularCommon(), {
        glob: true,
        include: ['locales/de', 'http'],
        exclude: ['locales/*', 'http'],
      })
    ).toEqual(['.', 'testing', 'upgrade']);
  });

  // The exclude drops the include before its missing-file check.
  it('exclude: an excluded include path is not checked, so a missing one builds', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(
      list(angularCommon(), {
        include: ['x', 'locales/xx', 'nothing/*'],
        exclude: ['x', 'locales/*', 'nothing/*'],
      })
    ).toEqual(['.', 'http', 'testing', 'upgrade']);
    // An excluded pattern is dropped too, so it gets no 'matches nothing' note.
    expect(warn).not.toHaveBeenCalled();
  });

  it("exclude: '.' leaves out the main entry", () => {
    expect(list(angularCommon(), { exclude: ['./'] })).toEqual(['http', 'testing', 'upgrade']);
  });

  it('lists an explicit key whose target for the platform is a script', () => {
    const exports = {
      './both': { browser: './b.js', node: './n.js' },
      './nested': { import: { types: './b.d.ts', browser: './b.js' } },
      './module': { module: './b.js' },
      './array': ['./b.js'],
      './node': { node: './n.js' },
      './node-import': { import: { node: './n.js' }, require: './c.cjs' },
      './styles': { browser: './x.css', default: './b.js' },
    };

    expect(list(lib({ exports }))).toEqual(['.', 'both', 'nested', 'module', 'array']);
    expect(list(lib({ exports }), {}, 'node')).toEqual([
      '.',
      'both',
      'module',
      'array',
      'node',
      'node-import',
      'styles',
    ]);
  });

  it('lists a wildcard export through the condition of the platform', () => {
    const io = lib(
      {
        exports: {
          '.': './index.js',
          './x/*': { node: './node/*.js', browser: './browser/*.js' },
        },
      },
      ['node/a.js', 'browser/b.js']
    );

    expect(list(io, { glob: true })).toEqual(['.', 'x/b']);
    expect(list(io, { glob: true }, 'node')).toEqual(['.', 'x/a']);
  });
});
