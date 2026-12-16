import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFreshRequire } from './fresh-require.js';

describe('createFreshRequire', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nf-require-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const at = (file: string) => path.join(root, file);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };

  // npm and yarn replace the files; the names often come from an inner file.
  it('reads a package upgraded in place, its inner files included', () => {
    const load = createFreshRequire(at('index.js'));
    write('cjs/index.js', `module.exports = require('./lib');`);
    write('cjs/lib.js', 'exports.foo = 1;');
    expect(load(at('cjs/index.js'))).toEqual({ foo: 1 });

    write('cjs/lib.js', 'exports.foo = 1; exports.added = 2;');
    expect(load(at('cjs/index.js'))).toEqual({ foo: 1, added: 2 });
  });

  // pnpm leaves the old version where it is and points the link at the new one.
  it('follows a symlink to its current target', () => {
    const load = createFreshRequire(at('index.js'));
    const link = (version: string) => {
      fs.rmSync(at('cjs'), { force: true });
      fs.symlinkSync(at(version), at('cjs'), 'junction');
    };
    write('v1/index.js', 'exports.foo = 1;');
    write('v2/index.js', 'exports.foo = 1; exports.added = 2;');
    link('v1');
    expect(load(at('cjs/index.js'))).toEqual({ foo: 1 });

    link('v2');
    expect(load(at('cjs/index.js'))).toEqual({ foo: 1, added: 2 });
  });

  it('leaves a module the process already loaded alone', () => {
    write('host.js', 'exports.state = {};');
    write('cjs/index.js', `exports.host = require('../host.js');`);
    const hostRequire = createRequire(at('index.js'));
    const host = hostRequire(at('host.js'));

    expect(createFreshRequire(at('index.js'))(at('cjs/index.js'))).toEqual({ host });
    expect(hostRequire(at('host.js'))).toBe(host);
  });

  it('forgets what a failing package loaded', () => {
    const load = createFreshRequire(at('index.js'));
    write('cjs/index.js', `require('./lib'); throw new Error('no window');`);
    write('cjs/lib.js', 'exports.foo = 1;');

    expect(() => load(at('cjs/index.js'))).toThrow('no window');
    expect(createRequire(at('index.js')).cache).not.toHaveProperty([at('cjs/lib.js')]);
  });
});
