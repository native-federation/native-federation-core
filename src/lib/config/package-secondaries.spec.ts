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
  platform: 'browser' | 'node' = 'browser',
  name = 'lib'
) =>
  listSecondaries(name, PKG, normalizeSecondaries(name, secondaries), {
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

  it.each([
    [false],
    [true],
    ['locales'],
    [[]],
    [null],
    [{ keepAll: true }],
    [{ skip: ['testing'] }],
    [{ resolveGlob: true }],
    [{ include: 'lib/locales/de' }],
    [{ exclude: [1] }],
    // A string is truthy, so 'false' would silently mean prune.
    [{ prune: 'false' }],
    [{ glob: 'no' }],
    [{ include: ['.'] }],
    [{ exclude: ['./testing'] }],
  ])('throws for secondaries: %j', secondaries => {
    expect(() => normalizeSecondaries('lib', secondaries as SecondariesConfig)).toThrow(
      `Package 'lib' sets secondaries: ${JSON.stringify(secondaries)}; it takes { prune, glob, ` +
        'include, exclude }, with prune and glob as booleans and include and exclude as arrays of ' +
        "full names, such as 'rxjs/testing'."
    );
  });
});

describe('listSecondaries', () => {
  it('lists the main entry and every explicit exports key that names a script', () => {
    expect(list(angularCommon())).toEqual(['lib', 'lib/http', 'lib/testing', 'lib/upgrade']);
  });

  it('lists only the main entry of a package without exports, and crawls nothing', () => {
    const io = lib({ main: 'index.js' }, ['sub/package.json', 'sub/index.js']);

    expect(list(io)).toEqual(['lib']);
  });

  it('glob: lists the scripts under each wildcard export, sorted, keeping the suffix', () => {
    const io = lib({ exports: { '.': './index.js', './components/*': './components/*' } }, [
      'components/icon.mjs',
      'components/button.js',
      'components/styles.css',
    ]);

    expect(list(io, { glob: true })).toEqual([
      'lib',
      'lib/components/button.js',
      'lib/components/icon.mjs',
    ]);
  });

  it('glob: lists the locales of @angular/common too', () => {
    expect(list(angularCommon(), { glob: true })).toEqual([
      'lib',
      'lib/http',
      'lib/testing',
      'lib/upgrade',
      'lib/locales/global/de',
      'lib/locales/de',
      'lib/locales/extra/en-GB',
      'lib/locales/fr',
    ]);
  });

  it("include: ['*'] matches the explicit keys and leaves a wildcard export alone", () => {
    expect(list(angularCommon(), { include: ['*'] })).toEqual([
      'lib',
      'lib/http',
      'lib/testing',
      'lib/upgrade',
    ]);
  });

  it('include: a pattern lists nothing, so a wildcard export stays unlisted without glob', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(list(angularCommon(), { include: ['lib/locales/*'] })).toEqual([
      'lib',
      'lib/http',
      'lib/testing',
      'lib/upgrade',
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('wildcard export need glob: true'));
  });

  // The include does not narrow what glob lists; it marks what matches as published unreached.
  it('include: with glob: true, a pattern matches the files glob lists', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(list(angularCommon(), { glob: true, include: ['lib/locales/*'] })).toEqual([
      'lib',
      'lib/http',
      'lib/testing',
      'lib/upgrade',
      'lib/locales/global/de',
      'lib/locales/de',
      'lib/locales/extra/en-GB',
      'lib/locales/fr',
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('include: a pattern that only a wildcard export could match lists nothing', () => {
    expect(list(angularCommon(), { include: ['lib/loc*'] })).toEqual([
      'lib',
      'lib/http',
      'lib/testing',
      'lib/upgrade',
    ]);
  });

  it('include: an exact path through a wildcard export whose file exists', () => {
    expect(list(angularCommon(), { include: ['lib/locales/de'] })).toContain('lib/locales/de');
  });

  it('include: throws for an exact path that does not resolve', () => {
    expect(() => list(angularCommon(), { include: ['lib/locales/xx'] })).toThrow(
      `secondaries.include of 'lib' names 'lib/locales/xx', which is no entry point of ${PKG}. ` +
        "Name entry points in full, such as 'lib/sub', or 'lib' for the main one, each in a .patch " +
        'of its own package.'
    );
  });

  it('include: throws for an exact path the exports do not export', () => {
    expect(() => list(angularCommon(), { include: ['lib/private'] })).toThrow(
      "secondaries.include of 'lib' names 'lib/private'"
    );
  });

  it('include: throws for a file the exports leave out', () => {
    const io = lib({ exports: { '.': './index.js' } }, ['internal/x.js']);

    expect(() => list(io, { include: ['lib/internal/x'] })).toThrow(
      "secondaries.include of 'lib' names 'lib/internal/x'"
    );
  });

  // Resolved in this package it would be published as an entry point of it.
  it('include: throws for a name of another package, also when this one has that subpath', () => {
    const io = lib({ exports: { './http': './http.js' } }, ['http.js']);

    expect(() => list(io, { include: ['react/http'] })).toThrow(
      "secondaries.include of 'lib' names 'react/http'"
    );
  });

  it('include: takes the package name for the main entry', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(list(lib({ main: 'index.js' }), { include: ['lib'] })).toEqual(['lib']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('include: takes any file of a package without exports, as Node does', () => {
    const io = lib({ main: 'index.js' }, ['internal/x.js', 'sub/index.js']);

    expect(list(io, { include: ['lib/internal/x', 'lib/internal/x.js', 'lib/sub'] })).toEqual([
      'lib',
      'lib/internal/x',
      'lib/internal/x.js',
      'lib/sub',
    ]);
  });

  it('include: takes a folder whose package.json names main without its extension', () => {
    const io = lib({}, ['sub/main.js']).setFile(
      path.join(LIB, 'sub/package.json'),
      JSON.stringify({ main: './main' })
    );

    expect(list(io, { include: ['lib/sub'] })).toEqual(['lib', 'lib/sub']);
  });

  it('include: a pattern that matches nothing warns', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(list(angularCommon(), { include: ['lib/nothing/*'] })).toEqual([
      'lib',
      'lib/http',
      'lib/testing',
      'lib/upgrade',
    ]);
    expect(warn).toHaveBeenCalledWith(
      "secondaries.include of 'lib' has 'lib/nothing/*', which matches no listed entry point. " +
        "Names are written in full, such as 'lib/*', and the files under a wildcard export need " +
        'glob: true.'
    );
  });

  // A pattern sees every exact path, wherever it is written.
  it.each([[['lib/loc*', 'lib/locales/de']], [['lib/locales/de', 'lib/loc*']]])(
    'include: %j matches the exact path whatever the order, without a note',
    include => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      expect(list(angularCommon(), { include })).toEqual([
        'lib',
        'lib/http',
        'lib/testing',
        'lib/upgrade',
        'lib/locales/de',
      ]);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it('exclude wins over include and glob, also within one object', () => {
    expect(
      list(angularCommon(), {
        glob: true,
        include: ['lib/locales/de', 'lib/http'],
        exclude: ['lib/locales/*', 'lib/http'],
      })
    ).toEqual(['lib', 'lib/testing', 'lib/upgrade']);
  });

  // The exclude drops the include before its missing-file check.
  it('exclude: an excluded include path is not checked, so a missing one builds', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(
      list(angularCommon(), {
        include: ['lib/x', 'lib/locales/xx', 'lib/nothing/*'],
        exclude: ['lib/x', 'lib/locales/*', 'lib/nothing/*'],
      })
    ).toEqual(['lib', 'lib/http', 'lib/testing', 'lib/upgrade']);
    // An excluded pattern is dropped too, so it gets no 'matches nothing' note.
    expect(warn).not.toHaveBeenCalled();
  });

  it('exclude: the package name leaves out the main entry only', () => {
    expect(list(angularCommon(), { exclude: ['lib'] })).toEqual([
      'lib/http',
      'lib/testing',
      'lib/upgrade',
    ]);
  });

  it("exclude: another package's name, or a path without this one's, leaves nothing out", () => {
    expect(list(angularCommon(), { exclude: ['react/http', 'http', 'testing'] })).toEqual([
      'lib',
      'lib/http',
      'lib/testing',
      'lib/upgrade',
    ]);
  });

  it.each(['*/testing/*', '**/testing/**'])('exclude: %s matches at every star', pattern => {
    const exports = { '.': './i.js', './a/testing': './t.js', './a/testing/b': './b.js' };

    expect(list(lib({ exports }), { exclude: [pattern] })).toEqual(['lib', 'lib/a/testing']);
  });

  it.each(['lib', '@org/lib'])('exclude: */testing leaves out %s/testing', name => {
    const io = lib({ exports: { '.': './index.js', './a': './a.js', './testing': './t.js' } });

    expect(list(io, { exclude: ['*/testing'] }, 'browser', name)).toEqual([name, `${name}/a`]);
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

    expect(list(lib({ exports }))).toEqual([
      'lib',
      'lib/both',
      'lib/nested',
      'lib/module',
      'lib/array',
    ]);
    expect(list(lib({ exports }), {}, 'node')).toEqual([
      'lib',
      'lib/both',
      'lib/module',
      'lib/array',
      'lib/node',
      'lib/node-import',
      'lib/styles',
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

    expect(list(io, { glob: true })).toEqual(['lib', 'lib/x/b']);
    expect(list(io, { glob: true }, 'node')).toEqual(['lib', 'lib/x/a']);
  });
});
