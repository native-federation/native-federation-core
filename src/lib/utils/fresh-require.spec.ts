import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FreshRequire } from './fresh-require.js';

describe('createFreshRequire', () => {
  // What the process around the build would get.
  const hostRequire = createRequire(import.meta.url);
  let root: string;
  let warn: ReturnType<typeof vi.fn>;
  let createFreshRequire: () => FreshRequire;
  // The files of the latest run whose names may be old.
  let outdated: string[];

  // Node's module cache outlives a test: each gets a folder and a copy of core's state of its own.
  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nf-require-'));
    vi.resetModules();
    const { logger } = await import('./logger.js');
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined) as never;
    ({ createFreshRequire } = await import('./fresh-require.js'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const file of Object.keys(hostRequire.cache)) {
      if (file.startsWith(root)) delete hostRequire.cache[file];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const at = (file: string) => path.join(root, file);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  const run = (...files: string[]) => {
    outdated = [];
    const load = createFreshRequire();
    return files.map(file => load(at(file), () => outdated.push(file)));
  };

  // A file that starts with this counts its evaluations.
  const counter = (file: string) => `globalThis[${JSON.stringify(at(file))}]`;
  const countsItself = (file: string) => `${counter(file)} = (${counter(file)} ?? 0) + 1;`;
  const evaluations = (file: string) => (globalThis as Record<string, unknown>)[at(file)];

  // npm and yarn replace the files, as an edit does; the names often come from an inner file.
  it('reads a package edited in place, its inner files included', () => {
    write('cjs/index.js', `module.exports = require('./lib');`);
    write('cjs/lib.js', 'exports.foo = 1;');
    expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);

    write('cjs/lib.js', 'exports.foo = 1; exports.added = 2;');
    expect(run('cjs/index.js')).toEqual([{ foo: 1, added: 2 }]);
    expect(outdated).toEqual([]);
  });

  // pnpm leaves the old version where it is and points the link at the new one.
  it('follows a symlink to its current target', () => {
    write('v1/index.js', 'exports.foo = 1;');
    write('v2/index.js', 'exports.foo = 1; exports.added = 2;');
    fs.symlinkSync(at('v1'), at('cjs'), 'junction');
    expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);

    fs.unlinkSync(at('cjs'));
    fs.symlinkSync(at('v2'), at('cjs'), 'junction');
    expect(run('cjs/index.js')).toEqual([{ foo: 1, added: 2 }]);
  });

  it('loads a file two entries share once per run', () => {
    write('shared.js', `${countsItself('shared.js')} exports.foo = 1;`);
    write('a.js', `module.exports = require('./shared');`);
    write('b.js', `module.exports = require('./shared');`);

    expect(run('a.js', 'b.js')).toEqual([{ foo: 1 }, { foo: 1 }]);
    expect(evaluations('shared.js')).toBe(1);
    run('a.js', 'b.js');
    expect(evaluations('shared.js')).toBe(2);
  });

  it('tries a package that throws, and what it loaded, once in a first run', () => {
    write('other.js', 'exports.bar = 1;');
    write('lib.js', countsItself('lib.js'));
    write('cjs.js', `${countsItself('cjs.js')} require('./lib'); throw new Error('no window');`);
    const onOutdated = vi.fn();
    const load = createFreshRequire();

    load(at('other.js'), onOutdated);
    expect(() => load(at('cjs.js'), onOutdated)).toThrow('no window');
    load(at('lib.js'), onOutdated);
    expect([evaluations('cjs.js'), evaluations('lib.js')]).toEqual([1, 1]);
    expect(onOutdated).not.toHaveBeenCalled();
  });

  // A require function holds on to every module it loaded.
  it('does not keep the modules of earlier runs in memory', () => {
    write('cjs.js', 'exports.loader = module.parent;');
    const loaders = [run('cjs.js'), run('cjs.js')].map(
      ([cjs]) => (cjs as NodeJS.Dict<unknown>).loader
    );

    expect(loaders[1]).not.toBe(loaders[0]);
  });

  describe('for the process around it', () => {
    it('leaves a module the process already holds alone', () => {
      write('host.js', 'exports.state = {};');
      write('cjs.js', `exports.host = require('./host');`);
      const host = hostRequire(at('host.js'));

      for (let i = 0; i < 2; i++) {
        const [cjs] = run('cjs.js') as [{ host: unknown }];
        expect(cjs.host).toBe(host);
      }
    });

    it('leaves a module the process loaded again itself alone', () => {
      write('host.js', 'exports.state = {};');
      run('host.js');
      delete hostRequire.cache[at('host.js')];
      const host = hostRequire(at('host.js'));

      expect(run('host.js')[0]).toBe(host);
      expect(hostRequire(at('host.js'))).toBe(host);
    });

    it('keeps one instance of a package that later runs load again', () => {
      write('cjs.js', 'exports.state = {};');
      run('cjs.js');
      const host = hostRequire(at('cjs.js'));

      expect(run('cjs.js')[0]).not.toBe(host);
      expect(hostRequire(at('cjs.js'))).toBe(host);
    });

    it('keeps a module the process reloads between two loads of a run', () => {
      for (const file of ['host.js', 'a.js', 'b.js']) write(file, 'exports.foo = 1;');
      hostRequire(at('host.js'));
      const load = createFreshRequire();
      load(at('a.js'), () => undefined);

      delete hostRequire.cache[at('host.js')];
      const reloaded = hostRequire(at('host.js'));
      load(at('b.js'), () => undefined);
      expect(hostRequire(at('host.js'))).toBe(reloaded);
    });

    // Node gives an empty module here once './lib' is gone from its cache. The import runs in a file
    // of its own, since the test runner handles one written here itself.
    it('keeps a package importable that a later run did not load', async () => {
      write('cjs/index.js', `module.exports = require('./lib');`);
      write('cjs/lib.js', 'exports.foo = 1;');
      write('other.js', 'exports.bar = 1;');
      run('cjs/index.js', 'other.js');
      run('other.js');

      const url = pathToFileURL(at('cjs/index.js')).href;
      write('import.js', 'module.exports = url => import(url);');
      const { default: cjs } = await hostRequire(at('import.js'))(url);
      expect(cjs).toEqual({ foo: 1 });
    });
  });

  describe('when the current files do not load', () => {
    // Node remembers that './lib' was lib.js.
    const loadThenMoveInnerFile = () => {
      write('cjs/index.js', `module.exports = require('./lib');`);
      write('cjs/lib.js', 'exports.foo = 1;');
      run('cjs/index.js');
      write('cjs/lib.js', 'exports.foo = 1; exports.second = 2;');
      run('cjs/index.js');
      fs.rmSync(at('cjs/lib.js'));
      write('cjs/lib/index.js', 'exports.foo = 1; exports.second = 2; exports.third = 3;');
    };

    it('gives the names it read last after a moved file, and warns', () => {
      loadThenMoveInnerFile();

      expect(run('cjs/index.js')).toEqual([{ foo: 1, second: 2 }]);
      expect(run('cjs/index.js')).toEqual([{ foo: 1, second: 2 }]);
      expect(outdated).toEqual(['cjs/index.js']);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenLastCalledWith(
        expect.stringMatching(/cjs.index\.js.*lib\.js.*earlier version.*restart the process/s)
      );
    });

    it('gives the names it read last when a symlink moves to a version that throws', () => {
      write('v1/index.js', 'exports.foo = 1;');
      write('v2/index.js', `throw new Error('no window');`);
      fs.symlinkSync(at('v1'), at('cjs'), 'junction');
      run('cjs/index.js');

      fs.unlinkSync(at('cjs'));
      fs.symlinkSync(at('v2'), at('cjs'), 'junction');
      expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);
      expect(outdated).toEqual(['cjs/index.js']);
      expect(warn).toHaveBeenCalledOnce();
    });

    it('reads a package from disk once it is fixed, when its first load threw', () => {
      write('cjs/index.js', `require('./lib'); throw new Error('broken');`);
      write('cjs/lib.js', 'exports.foo = 1;');
      expect(() => run('cjs/index.js')).toThrow('broken');

      write('cjs/index.js', `module.exports = require('./lib');`);
      write('cjs/lib.js', 'exports.foo = 1; exports.added = 2;');
      expect(run('cjs/index.js')).toEqual([{ foo: 1, added: 2 }]);
    });

    it('gives the names it read last when the process emptied the cache', () => {
      write('cjs.js', 'exports.foo = 1;');
      run('cjs.js');
      delete hostRequire.cache[at('cjs.js')];

      write('cjs.js', 'exports.foo = ;');
      expect(run('cjs.js')).toEqual([{ foo: 1 }]);
      expect(outdated).toEqual(['cjs.js']);
    });

    it('still reads the other packages from disk, in that run and the next', () => {
      write('other.js', 'exports.bar = 1;');
      run('other.js');
      loadThenMoveInnerFile();

      write('other.js', 'exports.second = 1;');
      expect(run('other.js', 'cjs/index.js')).toEqual([{ second: 1 }, { foo: 1, second: 2 }]);
      expect(outdated).toEqual(['cjs/index.js']);

      write('other.js', 'exports.third = 1;');
      expect(run('other.js')).toEqual([{ third: 1 }]);
    });

    it('reads the new names once a broken save is fixed', () => {
      write('cjs.js', `module.exports = require('./lib');`);
      write('lib.js', 'exports.foo = 1;');
      run('cjs.js');

      write('lib.js', 'exports.foo = 1; exports.added = ;');
      expect(run('cjs.js')).toEqual([{ foo: 1 }]);

      write('lib.js', 'exports.foo = 1; exports.added = 2;');
      expect(run('cjs.js')).toEqual([{ foo: 1, added: 2 }]);
      expect(outdated).toEqual([]);
    });

    // A plain require finds the file in Node's cache, so this must not be worse. The first
    // time there is no earlier version to warn about.
    it('loads new packages that need a file which loads only once', () => {
      write('once.js', `${countsItself('once.js')} if (${counter('once.js')} > 1) throw 1;`);
      run('once.js');
      write('a.js', `require('./once'); exports.foo = 1;`);
      write('b.js', `module.exports = require('./a');`);

      expect(run('a.js', 'b.js')).toEqual([{ foo: 1 }, { foo: 1 }]);
      expect(outdated).toEqual(['a.js', 'b.js']);
      expect(warn).not.toHaveBeenCalled();

      run('a.js');
      expect(warn).toHaveBeenCalledOnce();
    });

    // Default-only is right then, so the bundle may be cached, as in a first run.
    it('throws for a package that never loads, and does not call that outdated', () => {
      write('cjs.js', `throw new Error('no window');`);
      write('other.js', 'exports.bar = 1;');
      run('other.js');

      expect(() => run('cjs.js')).toThrow('no window');
      expect(outdated).toEqual([]);
    });
  });
});
