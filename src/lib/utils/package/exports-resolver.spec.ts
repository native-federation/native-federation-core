import { describe, expect, it } from 'vitest';
import * as path from 'path';
import {
  findOptimalExport,
  NOT_EXPORTED,
  replaceGlob,
  resolveExportsEntry,
} from './exports-resolver.js';
import type { ExportEntry, PackageInfo } from '../../domain/utils/package-json.contract.js';
import { asExported } from './__test-helpers__/as-exported.js';

const info: PackageInfo = { packageName: 'p', entryPoint: '/pkg', version: '1.0.0', esm: false };

describe('replaceGlob', () => {
  it('replaces the asterisk in string leaves', () => {
    expect(replaceGlob('./dist/*.js', 'sub')).toBe('./dist/sub.js');
  });

  it('replaces every asterisk in a string leaf', () => {
    expect(replaceGlob('./*/dist/*.js', 'sub')).toBe('./sub/dist/sub.js');
  });

  it('keeps an array target an array', () => {
    expect(replaceGlob(['./esm/*.js', './cjs/*.js'], 'a')).toEqual(['./esm/a.js', './cjs/a.js']);
  });

  it('keeps a null target null', () => {
    expect(replaceGlob({ import: null, default: './*.js' }, 'a')).toEqual({
      import: null,
      default: './a.js',
    });
  });

  it('keeps a scalar that is not a string as it is', () => {
    expect(replaceGlob({ import: true } as unknown as ExportEntry, 'a')).toEqual({ import: true });
  });

  it('recurses into condition objects', () => {
    expect(replaceGlob({ import: './esm/*.js', require: './cjs/*.js' }, 'a')).toEqual({
      import: './esm/a.js',
      require: './cjs/a.js',
    });
  });
});

describe('findOptimalExport', () => {
  it('joins a string target onto the entry point', () => {
    const result = findOptimalExport('./index.js', info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './index.js'));
  });

  it('prefers an ESM condition and marks the result esm', () => {
    const result = findOptimalExport({ require: './cjs.js', import: './esm.js' }, info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './esm.js'));
    expect(asExported(result)?.esm).toBe(true);
  });

  it('falls back to default, ignoring types', () => {
    const result = findOptimalExport({ types: './t.d.ts', default: './d.js' }, info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './d.js'));
  });

  // Before the platform narrowing the browser entry took './n.js', the first non-types key.
  it("falls back to the first non-types key, skipping the other platform's", () => {
    const target = { types: './t.d.ts', node: './n.js', browser: './b.js' };
    expect(asExported(findOptimalExport(target, info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', './b.js')
    );
    expect(asExported(findOptimalExport(target, info, 'node'))?.entryPoint).toBe(
      path.join('/pkg', './n.js')
    );
  });

  it('narrows inside a nested ESM condition', () => {
    const target = { import: { node: './n.mjs', browser: './b.mjs' }, require: './c.js' };
    expect(findOptimalExport(target, info, 'browser')).toMatchObject({
      entryPoint: path.join('/pkg', './b.mjs'),
      esm: true,
    });
    expect(findOptimalExport(target, info, 'node')).toMatchObject({
      entryPoint: path.join('/pkg', './n.mjs'),
      esm: true,
    });
  });

  it('moves past an ESM condition that holds only the other platform', () => {
    const target = { import: { node: './n.mjs' }, default: './d.js' };
    expect(asExported(findOptimalExport(target, info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', './d.js')
    );
  });

  // The ESM key is not tried a second time as the first other key; Node takes './b.js' too.
  it('moves past an ESM condition that resolves nothing to the next key', () => {
    const target = { import: { node: './n.mjs' }, browser: './b.js' };
    expect(findOptimalExport(target, info, 'browser')).toMatchObject({
      entryPoint: path.join('/pkg', './b.js'),
      esm: false,
    });
    expect(asExported(findOptimalExport(target, info, 'node'))?.entryPoint).toBe(
      path.join('/pkg', './n.mjs')
    );
  });

  it('matches nothing when only the other platform is listed', () => {
    expect(findOptimalExport({ node: './n.js' }, info, 'browser')).toBeUndefined();
    expect(findOptimalExport({ browser: './b.js' }, info, 'node')).toBeUndefined();
  });

  it('prefers default over a platform key listed before it', () => {
    const result = findOptimalExport({ node: './n.js', default: './d.js' }, info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './d.js'));
  });

  // Core has no set of active conditions: a custom key or `require` is taken when nothing
  // better resolves, where Node takes the platform key or nothing.
  it('takes an unknown condition listed first over a platform key', () => {
    const target = { 'react-native': './rn.js', browser: './b.js', node: './n.js' };
    expect(asExported(findOptimalExport(target, info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', './rn.js')
    );
    expect(asExported(findOptimalExport(target, info, 'node'))?.entryPoint).toBe(
      path.join('/pkg', './rn.js')
    );
  });

  it('takes require when nothing else is listed, and marks the result not esm', () => {
    const result = findOptimalExport({ require: './c.cjs' }, { ...info, esm: true }, 'browser');
    expect(result).toMatchObject({ entryPoint: path.join('/pkg', './c.cjs'), esm: false });
  });

  // Node throws ERR_INVALID_PACKAGE_CONFIG on a numeric key; core reads it as a condition name.
  it('reads a numeric key as a condition name', () => {
    const target = { 0: './zero.js' } as unknown as ExportEntry;
    expect(asExported(findOptimalExport(target, info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', './zero.js')
    );
  });

  it('takes the first non-types key when it names no platform', () => {
    const result = findOptimalExport(
      { types: './t.d.ts', worker: './w.js', node: './n.js' },
      info,
      'browser'
    );
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './w.js'));
  });

  it('applies the same order inside a nested ESM condition', () => {
    const result = findOptimalExport(
      { require: './c.js', import: { types: './t.d.ts', default: './esm.js' } },
      info,
      'browser'
    );
    expect(result).toMatchObject({ entryPoint: path.join('/pkg', './esm.js'), esm: true });
  });

  it('resolves the first element of an array target', () => {
    const result = findOptimalExport(['./first.js', './second.js'], info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './first.js'));
  });
});

describe('findOptimalExport with an array target', () => {
  it.each([
    ['a bare specifier', 'other-pkg/index.js'],
    ['an absolute path', '/abs/index.js'],
    ['a parent segment', './dist/../../index.js'],
    ['a node_modules segment', './node_modules/dep/index.js'],
    ['a node_modules segment in another case', './NODE_MODULES/dep/index.js'],
    ['a . segment', './dist/./index.js'],
    ['a parent segment after a backslash', './dist\\..\\..\\index.js'],
    ['a URL', 'https://example.com/index.js'],
  ])('skips %s to the next valid target', (_, invalid) => {
    const result = findOptimalExport([invalid, './valid.js'], info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './valid.js'));
  });

  it('skips a conditions object that resolves nothing', () => {
    const result = findOptimalExport([{ types: './t.d.ts' }, './valid.js'], info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './valid.js'));
  });

  it('is not exported when no element is a valid target', () => {
    expect(findOptimalExport(['../outside.js'], info, 'browser')).toBe(NOT_EXPORTED);
    expect(findOptimalExport([], info, 'browser')).toBe(NOT_EXPORTED);
  });

  it.each([
    ['a null element', [null, './x.mjs']],
    ['an element whose winning condition is null', [{ import: null }, './x.mjs']],
    [
      'an element whose winning condition is outside the package',
      [{ default: '../o.mjs' }, './x.mjs'],
    ],
  ])('skips %s to the next element', (_, target) => {
    expect(asExported(findOptimalExport(target, info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', './x.mjs')
    );
  });

  it('is not exported when the only element is null', () => {
    expect(findOptimalExport([null], info, 'browser')).toBe(NOT_EXPORTED);
  });
});

// Core works with file paths, not URLs; see package-resolution.md#differences-from-node.
describe('findOptimalExport with a target Node reads as a URL', () => {
  it('keeps a backslash in a valid target as part of the file name', () => {
    expect(asExported(findOptimalExport('./a\\b.js', info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', './a\\b.js')
    );
  });

  it('does not decode a percent-encoded segment', () => {
    expect(asExported(findOptimalExport('./%2e%2e/x.js', info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', './%2e%2e/x.js')
    );
  });
});

describe('findOptimalExport with a target outside the package', () => {
  it('is not exported', () => {
    expect(findOptimalExport('../outside.js', info, 'browser')).toBe(NOT_EXPORTED);
    expect(findOptimalExport('dist/index.js', info, 'browser')).toBe(NOT_EXPORTED);
  });

  it('is not exported under the condition that wins', () => {
    expect(
      findOptimalExport({ import: '../outside.mjs', default: './d.js' }, info, 'browser')
    ).toBe(NOT_EXPORTED);
  });
});

describe('findOptimalExport with a null target', () => {
  it('is not exported', () => {
    expect(findOptimalExport(null, info, 'browser')).toBe(NOT_EXPORTED);
  });

  it('is not exported under the condition that wins', () => {
    expect(findOptimalExport({ import: null, default: './d.js' }, info, 'browser')).toBe(
      NOT_EXPORTED
    );
  });

  // Node stops at `default: null` when no earlier condition matches; core used to try the next key.
  it('is not exported when nothing matches before default: null', () => {
    const target = { import: { node: './in.mjs' }, default: null };
    expect(findOptimalExport(target, info, 'browser')).toBe(NOT_EXPORTED);
  });

  // Here the other-platform filter, not the ESM key, leaves nothing before default: null.
  it('is not exported on the platform whose key is missing before default: null', () => {
    expect(findOptimalExport({ browser: './b.js', default: null }, info, 'node')).toBe(
      NOT_EXPORTED
    );
  });

  it('still takes a matching condition before default: null', () => {
    expect(
      asExported(findOptimalExport({ browser: './b.js', default: null }, info, 'browser'))
        ?.entryPoint
    ).toBe(path.join('/pkg', './b.js'));
  });
});

// Node rejects these as ERR_INVALID_PACKAGE_TARGET; core used to throw a TypeError on them.
describe('findOptimalExport with a target that is not a string, array, null or object', () => {
  it('is not exported under the condition that wins', () => {
    const target = { import: true, default: './d.js' } as unknown as ExportEntry;
    expect(findOptimalExport(target, info, 'browser')).toBe(NOT_EXPORTED);
  });

  it('is not exported as the whole exports field', () => {
    const exports = 5 as unknown as ExportEntry;
    expect(findOptimalExport(resolveExportsEntry(exports, '.'), info, 'browser')).toBe(
      NOT_EXPORTED
    );
  });
});

describe('resolveExportsEntry', () => {
  it('matches an exact subpath key', () => {
    expect(resolveExportsEntry({ './sub': './dist/sub.js' }, './sub')).toBe('./dist/sub.js');
  });

  it('expands a trailing-asterisk subpath pattern', () => {
    expect(resolveExportsEntry({ './*': './dist/*.js' }, './feature')).toBe('./dist/feature.js');
  });

  it('matches an exact key listed before a pattern', () => {
    expect(resolveExportsEntry({ './sub': './sub.js', './*': './dist/*.js' }, './sub')).toBe(
      './sub.js'
    );
  });

  it('expands a pattern into every condition of its target', () => {
    expect(
      resolveExportsEntry(
        { './features/*': { import: './esm/*.js', default: './cjs/*.js' } },
        './features/a'
      )
    ).toEqual({ import: './esm/a.js', default: './cjs/a.js' });
  });

  it('prefers an exact key over a pattern listed before it', () => {
    expect(resolveExportsEntry({ './*': './dist/*.js', './sub': './sub.js' }, './sub')).toBe(
      './sub.js'
    );
  });

  it('prefers the pattern with the longest text before the asterisk', () => {
    const exports = { './a/*': './a/*.js', './a/b/*': './ab/*.js' };
    expect(resolveExportsEntry(exports, './a/b/c')).toBe('./ab/c.js');
    expect(resolveExportsEntry(exports, './a/c')).toBe('./a/c.js');
  });

  it('breaks a tie on the text before the asterisk with the longer key', () => {
    const exports = { './a/*': './raw/*', './a/*.js': './dist/*.mjs' };
    expect(resolveExportsEntry(exports, './a/x.js')).toBe('./dist/x.mjs');
    expect(resolveExportsEntry(exports, './a/x.css')).toBe('./raw/x.css');
  });

  it('does not read a key with two asterisks as a pattern', () => {
    expect(resolveExportsEntry({ './a/*/*': './m/*.js' }, './a/b/c')).toBeUndefined();
  });

  it('matches the text after the asterisk as a suffix', () => {
    const exports = { './*.js': './dist/*.js' };
    expect(resolveExportsEntry(exports, './feature.js')).toBe('./dist/feature.js');
    expect(resolveExportsEntry(exports, './feature')).toBeUndefined();
  });

  it('does not match the package root against "./*"', () => {
    expect(resolveExportsEntry({ './*': './dist/*.js' }, '.')).toBeUndefined();
  });

  it('does not match a pattern with an empty part', () => {
    expect(resolveExportsEntry({ './a/*': './a/*.js' }, './a/')).toBeUndefined();
  });

  it('reads a string, an array or a conditions-only object as the root entry', () => {
    expect(resolveExportsEntry('./index.js', '.')).toBe('./index.js');
    expect(resolveExportsEntry(['./a.js', './b.js'], '.')).toEqual(['./a.js', './b.js']);
    expect(resolveExportsEntry({ import: './esm.js' }, '.')).toEqual({ import: './esm.js' });
    expect(resolveExportsEntry('./index.js', './sub')).toBeUndefined();
  });

  // Node throws ERR_INVALID_PACKAGE_CONFIG on mixed keys; core reads them as a subpath map.
  it('reads an object that mixes subpath and condition keys as a subpath map', () => {
    const exports = { '.': './dot.js', import: './e.mjs' };
    expect(resolveExportsEntry(exports, '.')).toBe('./dot.js');
    expect(resolveExportsEntry(exports, './x')).toBeUndefined();
  });

  it('returns a null target of the key that wins', () => {
    const exports = { './*': './dist/*.js', './internal/*': null };
    expect(resolveExportsEntry(exports, './internal/a')).toBeNull();
    expect(resolveExportsEntry({ '.': './i.js', './sub': null }, './sub')).toBeNull();
  });

  it('returns undefined without exports', () => {
    expect(resolveExportsEntry(undefined, './sub')).toBeUndefined();
  });

  it('returns undefined when no key matches', () => {
    expect(resolveExportsEntry({ './other': './o.js' }, './sub')).toBeUndefined();
  });
});
