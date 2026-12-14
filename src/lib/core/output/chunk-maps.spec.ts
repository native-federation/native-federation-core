import { describe, expect, it } from 'vitest';
import * as path from 'path';
import type {
  DenseSharedInfo,
  ExposesInfo,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import {
  assertNoChunkNameCollision,
  withChunkMapsCore,
  ownerChunks,
  readImportGraph,
} from './chunk-maps.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { chunkSpecifier } from '../../domain/core/chunk.js';

const OUT = path.resolve('/ws/dist');

const browser = (...fileNames: string[]): OutputFile[] =>
  fileNames.map(fileName => ({ fileName, platform: 'browser' }));

// A plain object stands in for the lexed graph: each value lists what a key imports statically, and
// after a `lazy:` prefix, through a literal import().
const graph = (edges: Record<string, string[]>) => (fileName: string) => {
  const deps = edges[fileName] ?? [];
  return {
    static: deps.filter(d => !d.startsWith('lazy:')),
    dynamic: deps.filter(d => d.startsWith('lazy:')).map(d => d.slice('lazy:'.length)),
  };
};

type Lists = { initial?: string[]; lazy?: string[] };

// The tables read as two lists; a record holds one list of tuples sorted by specifier.
const asTuples = ({ initial = [], lazy = [] }: Lists, bare = false) =>
  [
    ...initial.map(file => [chunkSpecifier(file, bare), file, 'eager']),
    ...lazy.map(file => [chunkSpecifier(file, bare), file, 'lazy']),
  ].sort(([a], [b]) => (a! < b! ? -1 : 1));

describe('ownerChunks', () => {
  it.each([
    ['no imports', {}, ['entry.js'], undefined],
    [
      'a chain',
      { 'entry.js': ['a.js'], 'a.js': ['b.js'] },
      ['entry.js'],
      { initial: ['a.js', 'b.js'] },
    ],
    [
      'a diamond, deduped',
      { 'entry.js': ['a.js', 'b.js'], 'a.js': ['c.js'], 'b.js': ['c.js'] },
      ['entry.js'],
      { initial: ['a.js', 'b.js', 'c.js'] },
    ],
    [
      'a cycle',
      { 'entry.js': ['a.js'], 'a.js': ['b.js'], 'b.js': ['a.js'] },
      ['entry.js'],
      { initial: ['a.js', 'b.js'] },
    ],
    // The runtime fetches the roots themselves; listing them would preload them twice.
    [
      'a chunk importing its root',
      { 'entry.js': ['a.js'], 'a.js': ['entry.js'] },
      ['entry.js'],
      { initial: ['a.js'] },
    ],
    [
      'several roots, each excluded',
      { 'x.js': ['y.js', 'c.js'], 'y.js': ['d.js'] },
      ['x.js', 'y.js'],
      { initial: ['c.js', 'd.js'] },
    ],
    // A lazy route's chunk is listed, so the runtime can map it, but not preloaded.
    ['a lazy chunk', { 'entry.js': ['lazy:route.js'] }, ['entry.js'], { lazy: ['route.js'] }],
    // What a lazy chunk imports statically is still only needed once the route loads.
    [
      'the static imports of a lazy chunk',
      { 'entry.js': ['lazy:route.js'], 'route.js': ['deep.js'] },
      ['entry.js'],
      { lazy: ['deep.js', 'route.js'] },
    ],
    // One static path to a chunk is enough to need it up front.
    [
      'a chunk reached both lazily and statically',
      { 'entry.js': ['lazy:route.js', 'a.js'], 'route.js': ['a.js'], 'a.js': ['lazy:route.js'] },
      ['entry.js'],
      { initial: ['a.js'], lazy: ['route.js'] },
    ],
    // Each list sorted whatever the import order, and a file in one list only: a.js is also
    // reached through the lazy m.js.
    [
      'lists sorted and disjoint',
      { 'entry.js': ['z.js', 'lazy:m.js', 'a.js', 'lazy:b.js'], 'm.js': ['a.js'] },
      ['entry.js'],
      { initial: ['a.js', 'z.js'], lazy: ['b.js', 'm.js'] },
    ],
    ['a root imported lazily', { 'entry.js': ['lazy:entry.js'] }, ['entry.js'], undefined],
    [
      'an .mjs chunk',
      { 'entry.mjs': ['chunk-AB12.mjs'] },
      ['entry.mjs'],
      { initial: ['chunk-AB12.mjs'] },
    ],
  ])('%s', (_name, edges, roots, expected?: Lists) => {
    // Strict: an owner with no chunk gets undefined, not [].
    expect(ownerChunks(roots, graph(edges), false)).toStrictEqual(expected && asTuples(expected));
  });

  // features.chunksInImportMap: the specifier is the stem the built code imports.
  it('names each chunk by its bare stem under features.chunksInImportMap', () => {
    const edges = { 'entry.mjs': ['chunk-AB12.mjs', 'lazy:chunk-CD34.js'] };
    expect(ownerChunks(['entry.mjs'], graph(edges), true)).toStrictEqual([
      ['chunk-AB12', 'chunk-AB12.mjs', 'eager'],
      ['chunk-CD34', 'chunk-CD34.js', 'lazy'],
    ]);
  });
});

describe('readImportGraph', () => {
  const importsOf = (files: Record<string, string>, listed = Object.keys(files), bare = false) => {
    const io = createMemoryIo();
    for (const [name, code] of Object.entries(files)) io.setFile(path.join(OUT, name), code);
    return readImportGraph(io, OUT, browser(...listed), bare ? Object.keys(files) : []);
  };
  const bareImportsOf = (files: Record<string, string>) =>
    importsOf(files, Object.keys(files), true);

  it('follows a bare chunk import back to its file under features.chunksInImportMap', () => {
    const of = bareImportsOf({ 'entry.js': `import 'chunk-AB12';`, 'chunk-AB12.js': '' });
    expect(of('entry.js')).toEqual({ static: ['chunk-AB12.js'], dynamic: [] });
  });

  it('stops at a bare name spelled like a chunk without features.chunksInImportMap', () => {
    const of = importsOf({ 'entry.js': `import 'chunk-AB12';`, 'chunk-AB12.js': '' });
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });

  it('follows a relative chunk import', () => {
    const of = importsOf({
      'entry.js': `import { a } from './chunk-AB12.js';`,
      'chunk-AB12.js': 'export const a = 1;',
    });
    expect(of('entry.js')).toEqual({ static: ['chunk-AB12.js'], dynamic: [] });
  });

  // The bare stem drops any script extension, so the reverse lookup must find an .mjs chunk too.
  it('follows imports to .mjs chunks', () => {
    const of = bareImportsOf({
      'entry.mjs': `import 'chunk-AB12'; import './chunk-CD34.mjs';`,
      'chunk-AB12.mjs': '',
      'chunk-CD34.mjs': '',
    });
    expect(of('entry.mjs')).toEqual({
      static: ['chunk-AB12.mjs', 'chunk-CD34.mjs'],
      dynamic: [],
    });
  });

  it('separates literal dynamic imports, relative and bare', () => {
    const of = bareImportsOf({
      'entry.js': `import './chunk-A.js'; const r = () => [import('./chunk-B.js'), import('chunk-C')];`,
      'chunk-A.js': '',
      'chunk-B.js': '',
      'chunk-C.js': '',
    });
    expect(of('entry.js')).toEqual({
      static: ['chunk-A.js'],
      dynamic: ['chunk-B.js', 'chunk-C.js'],
    });
  });

  // esbuild splits only on literal import(), so no chunk is reachable through a computed one.
  it('skips non-literal dynamic imports and import.meta', () => {
    const of = importsOf({
      'entry.js': `const u = import.meta.url; const r = name => import(name);`,
    });
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });

  it('stops a dynamic import at a bare specifier', () => {
    const of = importsOf({ 'entry.js': `const r = () => import('@angular/router');` });
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });

  // The import map resolves bare specifiers, possibly to another build's file.
  it('stops at bare specifiers', () => {
    const of = importsOf({ 'entry.js': `import '@angular/core'; import 'rxjs';` });
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });

  it('ignores relative imports of files this build did not write', () => {
    const of = importsOf({ 'entry.js': `import './elsewhere.js'; import './styles.css';` });
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });

  it('ignores a file on disk that the output list does not name', () => {
    const of = importsOf({ 'entry.js': `import './stray.js';`, 'stray.js': '' }, ['entry.js']);
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });

  // validateBareImports reports an unparsable file; here it only ends the walk.
  it('treats an unparsable file as having no imports', () => {
    const of = importsOf({ 'entry.js': 'import {' });
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });

  it('treats a missing file as having no imports', () => {
    const of = importsOf({}, ['entry.js']);
    expect(of('entry.js')).toEqual({ static: [], dynamic: [] });
  });
});

describe('withChunkMapsCore', () => {
  const exposed = (key: string, outFileName: string): ExposesInfo => ({ key, outFileName });
  const shared = (
    packageName: string,
    entries: Record<string, string>,
    extra: Partial<DenseSharedInfo> = {}
  ): DenseSharedInfo => ({
    singleton: true,
    strictVersion: true,
    requiredVersion: '^1.0.0',
    version: '1.0.0',
    packageName,
    entries,
    ...extra,
  });

  function run(files: Record<string, string>, info: Partial<DenseFederationInfo>, bare = false) {
    const io = createMemoryIo();
    for (const [name, code] of Object.entries(files)) io.setFile(path.join(OUT, name), code);
    const federationInfo: DenseFederationInfo = { name: 'mfe', exposes: [], shared: [], ...info };
    return withChunkMapsCore(io, OUT, browser(...Object.keys(files)), federationInfo, bare);
  }

  it('lists the chunk closure of each exposed module', () => {
    const result = run(
      {
        'home.js': `import './chunk-A.js'; import 'rxjs';`,
        'cart.js': `import './chunk-B.js';`,
        'chunk-A.js': `import './chunk-B.js';`,
        'chunk-B.js': '',
      },
      { exposes: [exposed('./Home', 'home.js'), exposed('./Cart', 'cart.js')] }
    );

    expect(result.exposes).toEqual([
      {
        key: './Home',
        outFileName: 'home.js',
        chunks: [
          ['./chunk-A.js', 'chunk-A.js', 'eager'],
          ['./chunk-B.js', 'chunk-B.js', 'eager'],
        ],
      },
      {
        key: './Cart',
        outFileName: 'cart.js',
        chunks: [['./chunk-B.js', 'chunk-B.js', 'eager']],
      },
    ]);
  });

  // A dev mapping entry may be named after its package; its import stays the import map's.
  it('never takes a bare import of a published entry for a chunk', () => {
    const result = run(
      { 'home.js': `import 'foo';`, 'foo.js': '' },
      { exposes: [exposed('./Home', 'home.js')], shared: [shared('foo', { foo: 'foo.js' })] },
      true
    );

    expect(result.exposes[0]).not.toHaveProperty('chunks');
  });

  it('lists bare stems under features.chunksInImportMap', () => {
    const result = run(
      {
        'home.js': `import 'chunk-A'; const r = () => import('chunk-B');`,
        'chunk-A.js': '',
        'chunk-B.js': '',
      },
      { exposes: [exposed('./Home', 'home.js')] },
      true
    );

    expect(result.exposes[0]!.chunks).toEqual([
      ['chunk-A', 'chunk-A.js', 'eager'],
      ['chunk-B', 'chunk-B.js', 'lazy'],
    ]);
  });

  it('lists lazy chunks apart from initial ones', () => {
    const result = run(
      {
        'home.js': `import './chunk-A.js'; const r = () => import('./chunk-R.js');`,
        'chunk-A.js': '',
        'chunk-R.js': `import './chunk-D.js';`,
        'chunk-D.js': '',
      },
      { exposes: [exposed('./Home', 'home.js')] }
    );

    expect(result.exposes[0]!.chunks).toEqual([
      ['./chunk-A.js', 'chunk-A.js', 'eager'],
      ['./chunk-D.js', 'chunk-D.js', 'lazy'],
      ['./chunk-R.js', 'chunk-R.js', 'lazy'],
    ]);
  });

  it('omits chunks when the module reaches none', () => {
    const result = run(
      { 'home.js': `import 'rxjs';` },
      { exposes: [exposed('./Home', 'home.js')] }
    );
    expect(result.exposes[0]).not.toHaveProperty('chunks');
  });

  // Shared and mapping records are owners like exposed modules: their roots are all of their entries,
  // and a bare import of another package ends the walk.
  it('lists the chunks of each shared record, initial over the union of its entries', () => {
    const core = shared('@angular/core', {
      '@angular/core': 'core.js',
      '@angular/core/rx': 'rx.js',
    });
    const result = run(
      {
        'core.js': `import './chunk-C.js'; const l = () => import('./chunk-L.js');`,
        'rx.js': `import '@angular/core'; import './chunk-R.js';`,
        'chunk-C.js': '',
        'chunk-L.js': '',
        'chunk-R.js': '',
      },
      { shared: [core] }
    );

    expect(result.shared[0]).toEqual({
      ...core,
      chunks: asTuples({ initial: ['chunk-C.js', 'chunk-R.js'], lazy: ['chunk-L.js'] }),
    });
  });

  it('leaves a shared record that reaches no chunk as it is', () => {
    const plain = shared('rxjs', { rxjs: 'rx.js' });
    const result = run({ 'rx.js': '' }, { shared: [plain] });
    expect(result.shared[0]).toBe(plain);
  });

  // The caller keeps the records it passes; writing into them would leak chunks it never asked
  // for.
  it('does not mutate its input', () => {
    const record = shared('@angular/core', { '@angular/core': 'core.js' }, { preload: true });
    const expose = exposed('./Home', 'home.js');
    run(
      {
        'core.js': `import './chunk-C.js';`,
        'home.js': `import './chunk-C.js';`,
        'chunk-C.js': '',
      },
      { shared: [record], exposes: [expose] }
    );
    expect(record).not.toHaveProperty('chunks');
    expect(expose).not.toHaveProperty('chunks');
  });
});

describe('assertNoChunkNameCollision', () => {
  const config = (chunksInImportMap: boolean, externals: string[] = []) =>
    ({ externals, features: { chunksInImportMap } }) as unknown as NormalizedFederationConfig;
  const info = (specifier: string): DenseFederationInfo => ({
    name: 'mfe',
    exposes: [{ key: './Home', outFileName: 'home.js', chunks: [[specifier, 'c.js', 'eager']] }],
    shared: [
      {
        singleton: true,
        strictVersion: true,
        requiredVersion: '^1.0.0',
        packageName: 'lib',
        entries: { lib: 'lib.js', 'lib/x': 'lib_x.js' },
      },
    ],
  });

  // The stem would be one more key in the owner's scope, shadowing or shadowed by the package.
  it.each([['lib'], ['lib/x']])('fails when a bare chunk name equals the published %s', name => {
    expect(() => assertNoChunkNameCollision(config(true), info(name))).toThrow(
      `The chunk 'c.js' is imported as '${name}', which is also a shared, mapped or external name`
    );
  });

  it('fails when a bare chunk name equals an external', () => {
    expect(() => assertNoChunkNameCollision(config(true, ['c']), info('c'))).toThrow(
      "imported as 'c'"
    );
  });

  // Equality only: a wildcard external never covers a chunk.
  it.each([
    [true, 'c', ['*']],
    [false, 'lib', []],
  ])('accepts chunksInImportMap %s, chunk %s, externals %j', (flag, specifier, externals) => {
    expect(() =>
      assertNoChunkNameCollision(config(flag, externals), info(specifier))
    ).not.toThrow();
  });
});
