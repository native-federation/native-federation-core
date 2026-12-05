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

  it('skips require and marks an import result esm', () => {
    const result = findOptimalExport({ require: './cjs.js', import: './esm.js' }, info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './esm.js'));
    expect(asExported(result)?.esm).toBe(true);
  });

  it('falls back to default, ignoring types', () => {
    const result = findOptimalExport({ types: './t.d.ts', default: './d.js' }, info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './d.js'));
  });

  it("takes its own platform's condition, skipping types and the other platform's", () => {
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

  it("takes default after the other platform's condition", () => {
    const result = findOptimalExport({ node: './n.js', default: './d.js' }, info, 'browser');
    expect(asExported(result)?.entryPoint).toBe(path.join('/pkg', './d.js'));
  });

  it('matches nothing when only require is listed', () => {
    expect(findOptimalExport({ require: './c.cjs' }, info, 'browser')).toBeUndefined();
    expect(findOptimalExport({ require: './c.cjs' }, info, 'node')).toBeUndefined();
  });

  // Node throws ERR_INVALID_PACKAGE_CONFIG on a numeric key; core never matches it.
  it('matches nothing under a numeric key', () => {
    const target = { 0: './zero.js' } as unknown as ExportEntry;
    expect(findOptimalExport(target, info, 'browser')).toBeUndefined();
  });

  it('matches nothing when only conditions outside the set are listed', () => {
    const target = { types: './t.d.ts', worker: './w.js', node: './n.js' };
    expect(findOptimalExport(target, info, 'browser')).toBeUndefined();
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

// INTENDED_DIFFS.D25: 4.x took an ESM key wherever it was listed, then `default`, then the first
// key that was not `types` or the other platform's. Each row's 4.x pick is in its comment.
describe('D25: findOptimalExport takes the first listed condition of the platform set', () => {
  it.each([
    {
      // 4.x: e.mjs
      title: 'default listed before import',
      target: { default: './d.js', import: './e.mjs' },
      browser: 'd.js',
      node: 'd.js',
    },
    {
      // 4.x: d.js
      title: 'both platform conditions before default',
      target: { node: './n.js', browser: './b.js', default: './d.js' },
      browser: 'b.js',
      node: 'n.js',
    },
    {
      // 4.x: rn.js
      title: 'an unknown condition listed first',
      target: { 'react-native': './rn.js', browser: './b.js', node: './n.js' },
      browser: 'b.js',
      node: 'n.js',
    },
    {
      // 4.x: the same
      title: 'development and production before default',
      target: { development: './dev.js', production: './prod.js', default: './d.js' },
      browser: 'd.js',
      node: 'd.js',
    },
    {
      // 4.x: s.mjs, module-sync being an ESM key
      title: 'module-sync before default',
      target: { 'module-sync': './s.mjs', default: './d.js' },
      browser: 'd.js',
      node: 'd.js',
    },
    {
      // 4.x: i.mjs
      title: 'a platform condition holding import, before import',
      target: { browser: { import: './bi.mjs' }, node: { import: './ni.mjs' }, import: './i.mjs' },
      browser: 'bi.mjs',
      node: 'ni.mjs',
    },
    {
      // 4.x: the same
      title: 'module before import',
      target: { module: './m.mjs', import: './i.mjs' },
      browser: 'm.mjs',
      node: 'm.mjs',
    },
    {
      // 4.x: the same
      title: 'an es-year condition before default',
      target: { es2020: './e.mjs', default: './d.js' },
      browser: 'e.mjs',
      node: 'e.mjs',
    },
    {
      // 4.x: d.js, esnext not being an ESM key
      title: 'esnext before default',
      target: { esnext: './e.mjs', default: './d.js' },
      browser: 'e.mjs',
      node: 'e.mjs',
    },
    {
      // 4.x: e.mjs, esm being an ESM key
      title: 'es5 and esm before default',
      target: { es5: './5.js', esm: './e.mjs', default: './d.js' },
      browser: 'd.js',
      node: 'd.js',
    },
  ])('$title', ({ target, browser, node }) => {
    expect(asExported(findOptimalExport(target, info, 'browser'))?.entryPoint).toBe(
      path.join('/pkg', browser)
    );
    expect(asExported(findOptimalExport(target, info, 'node'))?.entryPoint).toBe(
      path.join('/pkg', node)
    );
  });

  it('marks a module, import or es-year result esm, and a platform or default result by the package', () => {
    expect(findOptimalExport({ module: './m.js' }, info, 'browser')).toMatchObject({ esm: true });
    expect(findOptimalExport({ es2015: './e.js' }, info, 'node')).toMatchObject({ esm: true });
    expect(findOptimalExport({ browser: './b.js' }, info, 'browser')).toMatchObject({
      esm: false,
    });
    expect(findOptimalExport({ browser: { import: './b.mjs' } }, info, 'browser')).toMatchObject({
      esm: true,
    });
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

  // Here the platform set, not a nested condition, leaves nothing before default: null.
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
