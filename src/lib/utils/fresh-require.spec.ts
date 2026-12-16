import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('createFreshRequire', () => {
  const hostRequire = createRequire(import.meta.url);
  let root: string;
  let warn: ReturnType<typeof vi.fn>;
  // One per shared run.
  let createFreshRequire: () => (absPath: string) => unknown;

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
  const remove = (file: string) => fs.rmSync(at(file), { recursive: true });
  const link = (target: string) => {
    fs.rmSync(at('cjs'), { force: true });
    fs.symlinkSync(at(target), at('cjs'), 'junction');
  };
  const run = (...files: string[]) => files.map(at).map(createFreshRequire());
  // `evaluated` counts per file; a file that refuses a second evaluation throws on it.
  const evaluated = (file: string) => (globalThis as Record<string, unknown>)[at(file)];
  const count = (file: string) => {
    const key = `globalThis[${JSON.stringify(at(file))}]`;
    return `${key} = (${key} ?? 0) + 1;`;
  };
  const writeLoadOnce = (file: string) =>
    write(
      file,
      `${count(file)}
       if (globalThis[${JSON.stringify(at(file))}] > 1) throw new Error('loaded twice');
       exports.foo = 1;`
    );

  // npm and yarn replace the files, as an edit does; the names often come from an inner file.
  it('reads a package edited in place, its inner files included', () => {
    write('cjs/index.js', `module.exports = require('./lib');`);
    write('cjs/lib.js', 'exports.foo = 1;');
    expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);

    write('cjs/lib.js', 'exports.foo = 1; exports.added = 2;');
    expect(run('cjs/index.js')).toEqual([{ foo: 1, added: 2 }]);
    expect(warn).not.toHaveBeenCalled();
  });

  // pnpm leaves the old version where it is and points the link at the new one.
  it('follows a symlink to its current target', () => {
    write('v1/index.js', 'exports.foo = 1;');
    write('v2/index.js', 'exports.foo = 1; exports.added = 2;');
    link('v1');
    expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);

    link('v2');
    expect(run('cjs/index.js')).toEqual([{ foo: 1, added: 2 }]);
  });

  it('leaves a module the process already holds alone', () => {
    write('host.js', 'exports.state = {};');
    write('cjs/index.js', `exports.host = require('../host.js');`);
    const host = hostRequire(at('host.js'));

    for (let i = 0; i < 2; i++) {
      const [cjs] = run('cjs/index.js') as [{ host: unknown }];
      expect(cjs.host).toBe(host);
    }
    expect(hostRequire(at('host.js'))).toBe(host);
  });

  it('leaves a module the process loaded again itself alone', () => {
    write('host.js', 'exports.state = {};');
    run('host.js');
    delete hostRequire.cache[at('host.js')];
    const host = hostRequire(at('host.js'));

    run();
    expect(hostRequire(at('host.js'))).toBe(host);
  });

  it('loads a file two entries share once per run', () => {
    write('shared.js', `${count('shared.js')} exports.foo = 1;`);
    write('a.js', `module.exports = require('./shared');`);
    write('b.js', `module.exports = require('./shared');`);

    expect(run('a.js', 'b.js')).toEqual([{ foo: 1 }, { foo: 1 }]);
    expect(evaluated('shared.js')).toBe(1);
    run('a.js', 'b.js');
    expect(evaluated('shared.js')).toBe(2);
  });

  it('tries a package that throws once in a first run', () => {
    write('cjs.js', `${count('cjs.js')} throw new Error('no window');`);

    expect(() => run('cjs.js')).toThrow('no window');
    expect(evaluated('cjs.js')).toBe(1);
  });

  describe('when a load fails after forgetting', () => {
    // Node remembers that './lib' was lib.js.
    const moveInnerFile = () => {
      write('cjs/index.js', `module.exports = require('./lib');`);
      write('cjs/lib.js', 'exports.foo = 1;');
      run('cjs/index.js');
      remove('cjs/lib.js');
      write('cjs/lib/index.js', 'exports.foo = 1; exports.added = 2;');
    };

    it('falls back to the earlier names and warns, in every later run', () => {
      moveInnerFile();

      for (let i = 1; i <= 3; i++) {
        expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);
        expect(warn).toHaveBeenCalledTimes(i);
      }
      expect(warn).toHaveBeenLastCalledWith(
        expect.stringMatching(/cjs.index\.js.*earlier version.*delete the cache folder/s)
      );
    });

    // A run skips the packages its cache holds.
    it('remembers a package that runs in between did not load', () => {
      moveInnerFile();
      write('other.js', 'exports.bar = 1;');
      run('other.js');

      expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);
    });

    it('still reads the other packages of the run from disk', () => {
      write('other.js', 'exports.bar = 1;');
      run('other.js');
      moveInnerFile();
      write('other.js', `${count('other.js')} exports.bar = 1; exports.added = 2;`);

      expect(run('other.js', 'cjs/index.js', 'other.js')).toEqual([
        { bar: 1, added: 2 },
        { foo: 1 },
        { bar: 1, added: 2 },
      ]);
      expect(evaluated('other.js')).toBe(1);
    });

    it('falls back to the version a moved symlink pointed at, also when it is gone', () => {
      write('v1/index.js', 'exports.foo = 1;');
      write('v2/index.js', `throw new Error('no window');`);
      link('v1');
      run('cjs/index.js');
      link('v2');
      remove('v1');

      expect(run('cjs/index.js')).toEqual([{ foo: 1 }]);
    });

    // A plain require finds both in Node's cache, so this must not be worse.
    it.each([
      ['before', ['./shared', './extra']],
      ['after', ['./extra', './shared']],
    ])('loads new packages that need a load-once file %s another', (_order, files) => {
      writeLoadOnce('shared.js');
      writeLoadOnce('extra.js');
      write('a.js', `require('./shared');`);
      run('a.js');
      for (const file of ['b.js', 'c.js']) {
        write(file, `${files.map(f => `require('${f}');`).join('')} exports.foo = 1;`);
      }

      expect(run('b.js', 'c.js')).toEqual([{ foo: 1 }, { foo: 1 }]);
    });

    // Two builders may build at the same time.
    it('keeps the names of a run another run starts in the middle of', () => {
      writeLoadOnce('shared.js');
      write('a.js', `module.exports = require('./shared');`);
      write('b.js', `module.exports = require('./shared');`);

      const first = createFreshRequire();
      expect(first(at('a.js'))).toEqual({ foo: 1 });
      const second = createFreshRequire();
      expect(first(at('b.js'))).toEqual({ foo: 1 });
      expect(second(at('a.js'))).toEqual({ foo: 1 });
    });

    it('keeps a module the process loaded since', () => {
      moveInnerFile();
      write('host.js', 'exports.state = {};');
      run('host.js');
      run();
      const host = hostRequire(at('host.js'));

      run('cjs/index.js');
      run();
      expect(hostRequire(at('host.js'))).toBe(host);
    });

    it('only throws for a package that never loads', () => {
      write('other.js', 'exports.bar = 1;');
      write('cjs.js', `throw new Error('no window');`);

      for (let i = 0; i < 3; i++) {
        expect(() => run('other.js', 'cjs.js')).toThrow('no window');
      }
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
