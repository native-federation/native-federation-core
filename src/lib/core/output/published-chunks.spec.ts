import { describe, expect, it } from 'vitest';
import * as path from 'path';
import type {
  FederationInfo,
  SharedInfo,
  ExposesInfo,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import {
  assertNoChunkNameCollision,
  chunkImportsOf,
  eagerChunksOf,
  readStaticImports,
  withPublishedChunksCore,
} from './published-chunks.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';

const OUT = path.resolve('/ws/dist');

// A bundle reports which of its files are chunks; these fixtures name them `chunk-*`.
const browser = (...fileNames: string[]): OutputFile[] =>
  fileNames.map(fileName =>
    fileName.startsWith('chunk-')
      ? { fileName, platform: 'browser', chunk: true }
      : { fileName, platform: 'browser' }
  );

// A plain object stands in for the lexed files: what each imports statically.
const importing = (edges: Record<string, string[]>) => (fileName: string) => edges[fileName] ?? [];

// In these tables every file but the roots is a chunk.
const chunksBut = (edges: Record<string, string[]>, roots: string[]) =>
  new Set(
    Object.entries(edges)
      .flat(2)
      .filter(file => !roots.includes(file))
  );

describe('eagerChunksOf', () => {
  it.each([
    ['no imports', {}, ['entry.js'], []],
    ['a chain', { 'entry.js': ['a.js'], 'a.js': ['b.js'] }, ['entry.js'], ['a.js', 'b.js']],
    [
      'a diamond, deduped',
      { 'entry.js': ['a.js', 'b.js'], 'a.js': ['c.js'], 'b.js': ['c.js'] },
      ['entry.js'],
      ['a.js', 'b.js', 'c.js'],
    ],
    [
      'a cycle',
      { 'entry.js': ['a.js'], 'a.js': ['b.js'], 'b.js': ['a.js'] },
      ['entry.js'],
      ['a.js', 'b.js'],
    ],
    // The runtime fetches the roots themselves; listing them would preload them twice.
    [
      'a chunk importing its root',
      { 'entry.js': ['a.js'], 'a.js': ['entry.js'] },
      ['entry.js'],
      ['a.js'],
    ],
    [
      'several roots, each excluded',
      { 'x.js': ['y.js', 'c.js'], 'y.js': ['d.js'] },
      ['x.js', 'y.js'],
      ['c.js', 'd.js'],
    ],
    [
      'sorted, whatever the import order',
      { 'entry.js': ['z.js', 'a.js'] },
      ['entry.js'],
      ['a.js', 'z.js'],
    ],
    ['an .mjs chunk', { 'entry.mjs': ['chunk-AB12.mjs'] }, ['entry.mjs'], ['chunk-AB12.mjs']],
  ])('%s', (_name, edges: Record<string, string[]>, roots, expected) => {
    expect(eagerChunksOf(roots, importing(edges), chunksBut(edges, roots))).toEqual(expected);
  });

  // Rollup-family bundlers import one entry from another: the walk goes through it, but the entry
  // is published by its own owner, never as a chunk.
  it("walks through another owner's entry without listing it", () => {
    const edges = { 'a.js': ['b.js'], 'b.js': ['chunk-B.js'] };
    expect(eagerChunksOf(['a.js'], importing(edges), new Set(['chunk-B.js']))).toEqual([
      'chunk-B.js',
    ]);
  });
});

describe('chunkImportsOf', () => {
  // The order the adapter reports files in must not move a byte of remoteEntry.json.
  it('names every chunk once by its stem, sorted, and no entry or asset', () => {
    const files = browser('home.js', 'chunk-B.js', 'chunk-A.mjs', 'chunk-B.js', 'worker.js');
    expect(Object.entries(chunkImportsOf(files))).toEqual([
      ['chunk-A', 'chunk-A.mjs'],
      ['chunk-B', 'chunk-B.js'],
    ]);
  });
});

describe('readStaticImports', () => {
  const importsOf = (files: Record<string, string>, listed = Object.keys(files), bare = false) => {
    const io = createMemoryIo();
    for (const [name, code] of Object.entries(files)) io.setFile(path.join(OUT, name), code);
    const outputs = browser(...listed);
    return readStaticImports(io, OUT, outputs, bare ? chunkImportsOf(outputs) : {});
  };
  const bareImportsOf = (files: Record<string, string>) =>
    importsOf(files, Object.keys(files), true);

  it('follows a bare chunk import back to its file under chunkFiles.relative: false', () => {
    const of = bareImportsOf({ 'entry.js': `import 'chunk-AB12';`, 'chunk-AB12.js': '' });
    expect(of('entry.js')).toEqual(['chunk-AB12.js']);
  });

  // An npm package may be named like a file: `chart.js` next to the output of an expose './chart'.
  it('stops at a bare import spelled like a file of this build', () => {
    const of = importsOf({ 'entry.js': `import 'chart.js';`, 'chart.js': '' });
    expect(of('entry.js')).toEqual([]);
  });

  it('follows a relative chunk import', () => {
    const of = importsOf({
      'entry.js': `import { a } from './chunk-AB12.js';`,
      'chunk-AB12.js': 'export const a = 1;',
    });
    expect(of('entry.js')).toEqual(['chunk-AB12.js']);
  });

  // The bare stem drops any script extension, so the reverse lookup must find an .mjs chunk too.
  it('follows imports to .mjs chunks', () => {
    const of = bareImportsOf({
      'entry.mjs': `import 'chunk-AB12'; import './chunk-CD34.mjs';`,
      'chunk-AB12.mjs': '',
      'chunk-CD34.mjs': '',
    });
    expect(of('entry.mjs')).toEqual(['chunk-AB12.mjs', 'chunk-CD34.mjs']);
  });

  it('leaves out dynamic imports, relative, bare and computed, and import.meta', () => {
    const of = bareImportsOf({
      'entry.js':
        `import './chunk-A.js'; const u = import.meta.url; ` +
        `const r = n => [import('./chunk-B.js'), import('chunk-C'), import(n)];`,
      'chunk-A.js': '',
      'chunk-B.js': '',
      'chunk-C.js': '',
    });
    expect(of('entry.js')).toEqual(['chunk-A.js']);
  });

  // The import map resolves bare specifiers, possibly to another build's file.
  it('stops at bare specifiers', () => {
    const of = bareImportsOf({ 'entry.js': `import '@angular/core'; import 'toString';` });
    expect(of('entry.js')).toEqual([]);
  });

  it('ignores relative imports of files this build did not write', () => {
    const of = importsOf({ 'entry.js': `import './elsewhere.js'; import './styles.css';` });
    expect(of('entry.js')).toEqual([]);
  });

  it('ignores a file on disk that the output list does not name', () => {
    const of = importsOf({ 'entry.js': `import './stray.js';`, 'stray.js': '' }, ['entry.js']);
    expect(of('entry.js')).toEqual([]);
  });

  // validateBareImports reports an unparsable file; here it only ends the walk.
  it('treats an unparsable file as having no imports', () => {
    const of = importsOf({ 'entry.js': 'import {' });
    expect(of('entry.js')).toEqual([]);
  });

  it('treats a missing file as having no imports', () => {
    const of = importsOf({}, ['entry.js']);
    expect(of('entry.js')).toEqual([]);
  });
});

describe('withPublishedChunksCore', () => {
  const exposed = (key: string, outFileName: string): ExposesInfo => ({ key, outFileName });
  const shared = (
    packageName: string,
    entries: Record<string, string>,
    extra: Partial<SharedInfo> = {}
  ): SharedInfo => ({
    singleton: true,
    strictVersion: true,
    requiredVersion: '^1.0.0',
    version: '1.0.0',
    packageName,
    entries,
    ...extra,
  });

  function run(
    files: Record<string, string>,
    info: Partial<FederationInfo>,
    bare = false,
    // One bundle of exposed modules by default.
    bundles: Record<string, OutputFile[]> = { exposed: browser(...Object.keys(files)) }
  ) {
    const io = createMemoryIo();
    for (const [name, code] of Object.entries(files)) io.setFile(path.join(OUT, name), code);
    const federationInfo: FederationInfo = {
      $version: 'v5',
      name: 'mfe',
      exposes: [],
      shared: [],
      ...info,
    };
    return withPublishedChunksCore(io, OUT, bundles, federationInfo, !bare);
  }

  it('lists the static chunk closure of each exposed module', () => {
    const result = run(
      {
        'home.js': `import './chunk-A.js'; import 'rxjs';`,
        'cart.js': `import './chunk-B.js';`,
        'chunk-A.js': `import './chunk-B.js';`,
        'chunk-B.js': '',
      },
      { exposes: [exposed('./Home', 'home.js'), exposed('./Cart', 'cart.js')] }
    );

    expect(result.chunks).toEqual({
      exposed: {
        exposes: { './Home': ['chunk-A.js', 'chunk-B.js'], './Cart': ['chunk-B.js'] },
      },
    });
  });

  // A dev entry may be named after its package, and a worker is an asset: a bare import that
  // spells either stays the import map's, so the walk does not go on into what they import.
  it('takes a bare import only for a file the bundle reported as a chunk', () => {
    const result = run(
      {
        'home.js': `import 'foo'; import 'cart'; import 'worker';`,
        'cart.js': `import './chunk-C.js';`,
        'foo.js': `import './chunk-F.js';`,
        'worker.js': `import './chunk-W.js';`,
        'chunk-C.js': '',
        'chunk-F.js': '',
        'chunk-W.js': '',
      },
      {
        exposes: [exposed('./Home', 'home.js'), exposed('./Cart', 'cart.js')],
        shared: [shared('foo', { foo: 'foo.js' })],
      },
      true
    );

    expect(result.chunks?.['exposed']?.exposes).not.toHaveProperty('./Home');
  });

  // Whoever writes an import map by hand needs a row for each, a lazy one too.
  it('names every chunk of the remote once under chunkFiles.relative: false', () => {
    const result = run(
      {
        'home.js': `import 'chunk-A'; const r = () => import('chunk-B');`,
        'cart.js': `import 'chunk-A';`,
        'chunk-A.js': '',
        'chunk-B.js': `import 'chunk-D';`,
        'chunk-D.js': '',
      },
      { exposes: [exposed('./Home', 'home.js'), exposed('./Cart', 'cart.js')] },
      true
    );

    expect(result.chunkImports).toEqual({
      'chunk-A': 'chunk-A.js',
      'chunk-B': 'chunk-B.js',
      'chunk-D': 'chunk-D.js',
    });
    expect(result.chunks!['exposed']!.exposes).toEqual({
      './Home': ['chunk-A.js'],
      './Cart': ['chunk-A.js'],
    });
  });

  // The bare name is the import map's then, possibly an npm package's.
  it('takes no bare import for a chunk when chunk imports are relative', () => {
    const result = run(
      { 'home.js': `import 'chunk-A';`, 'chunk-A.js': '' },
      { exposes: [exposed('./Home', 'home.js')] }
    );
    expect(result).not.toHaveProperty('chunks');
  });

  it.each([
    [
      'chunk imports are relative',
      { 'home.js': `import './chunk-A.js';`, 'chunk-A.js': '' },
      false,
    ],
    ['the remote has no chunk', { 'home.js': '' }, true],
  ])('omits chunkImports when %s', (_, files: Record<string, string>, bare) => {
    expect(run(files, { exposes: [exposed('./Home', 'home.js')] }, bare)).not.toHaveProperty(
      'chunkImports'
    );
  });

  // A lazy route's chunk, and what that imports, is only needed once the route loads; one static
  // path to a chunk is enough to need it up front.
  it('leaves out a chunk reached only through import()', () => {
    const result = run(
      {
        'home.js': `import './chunk-A.js'; const r = () => import('./chunk-R.js');`,
        'chunk-A.js': '',
        'chunk-R.js': `import './chunk-A.js'; import './chunk-D.js';`,
        'chunk-D.js': '',
      },
      { exposes: [exposed('./Home', 'home.js')] }
    );

    expect(result.chunks).toEqual({ exposed: { exposes: { './Home': ['chunk-A.js'] } } });
  });

  it.each([
    ['none', `import 'rxjs';`],
    ['only lazy ones', `const r = () => import('./chunk-R.js');`],
  ])('omits chunks when the module reaches %s', (_, code) => {
    const result = run(
      { 'home.js': code, 'chunk-R.js': '' },
      { exposes: [exposed('./Home', 'home.js')] }
    );
    expect(result).not.toHaveProperty('chunks');
  });

  const pool = {
    'p.js': `import 'q'; import './chunk-P.js'; const l = () => import('./chunk-L.js');`,
    'p-sub.js': `import './chunk-S.js';`,
    'q.js': `import './chunk-Q.js';`,
    'solo.js': '',
    'home.js': `const l = () => import('./chunk-H.js');`,
    'worker.js': '',
    'chunk-P.js': '',
    'chunk-S.js': '',
    'chunk-L.js': '',
    'chunk-Q.js': '',
    'chunk-H.js': '',
  };
  const poolBundles = {
    pool: browser(
      ...['p.js', 'p-sub.js', 'q.js', 'worker.js', 'worker.js.map'],
      ...['chunk-P.js', 'chunk-S.js', 'chunk-L.js', 'chunk-Q.js']
    ),
    solo: browser('solo.js'),
    styles: browser('style.css'),
    exposed: browser('home.js', 'chunk-H.js'),
  };
  // Core hashes every script and nothing else.
  const integrity = Object.fromEntries(Object.keys(pool).map(file => [file, 'sha384-x']));
  const runPool = (preload: string[], extra = {}, bundles: typeof poolBundles = poolBundles) =>
    run(
      pool,
      {
        exposes: [exposed('./Home', 'home.js')],
        shared: [
          shared('p', { p: 'p.js', 'p/sub': 'p-sub.js' }),
          shared('q', { q: 'q.js' }),
          shared('solo', { solo: 'solo.js' }),
        ].map(s => (preload.includes(s.packageName) ? { ...s, preload: true as const } : s)),
        ...extra,
      },
      false,
      bundles
    ).chunks;

  // All entries of the package count, and a bare import of another package ends the walk.
  it('lists what the packages with preload need, in one list for the bundle', () => {
    expect(runPool([])).toBeUndefined();
    expect(runPool(['p', 'solo'])).toEqual({
      pool: { packages: ['p', 'q'], eager: ['chunk-P.js', 'chunk-S.js'] },
    });
    expect(runPool(['p', 'q'])!['pool']!.eager).toEqual(['chunk-P.js', 'chunk-Q.js', 'chunk-S.js']);
  });

  it('lists the other scripts of a bundle with integrity, and nothing for a lone package', () => {
    expect(runPool(['p'], { integrity })).toEqual({
      pool: {
        packages: ['p', 'q'],
        eager: ['chunk-P.js', 'chunk-S.js'],
        other: ['chunk-L.js', 'chunk-Q.js', 'worker.js'],
      },
    });
  });

  // Its hash would go with the first bundle that is not in use.
  it.each(['solo', 'exposed'] as const)('leaves a script %s has too out of `other`', bundle => {
    const twice = { ...poolBundles, [bundle]: [...poolBundles[bundle], ...browser('chunk-Q.js')] };
    const chunks = runPool([], { integrity }, twice);
    expect(chunks).toEqual({
      pool: {
        packages: ['p', 'q'],
        other: ['chunk-L.js', 'chunk-P.js', 'chunk-S.js', 'worker.js'],
      },
    });
  });

  // Two chunks of one bundle that get the same content also get one name.
  it('lists a chunk that its bundle reports twice once', () => {
    const twice = { ...poolBundles, pool: [...poolBundles.pool, ...browser('chunk-L.js')] };
    expect(runPool(['p'], { integrity }, twice)).toEqual(runPool(['p'], { integrity }));
  });

  // Without a row each would count as built alone.
  it('names the packages of a pool without chunks with integrity', () => {
    const plain = { ...poolBundles, pool: browser('p.js', 'p-sub.js', 'q.js') };
    expect(runPool([], { integrity }, plain)).toEqual({ pool: { packages: ['p', 'q'] } });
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
    expect(record).toEqual(
      shared('@angular/core', { '@angular/core': 'core.js' }, { preload: true })
    );
    expect(expose).toEqual(exposed('./Home', 'home.js'));
  });
});

describe('assertNoChunkNameCollision', () => {
  const config = (externals: string[] = []) =>
    ({ externals }) as unknown as NormalizedFederationConfig;
  const info = (chunkImports?: Record<string, string>): FederationInfo => ({
    $version: 'v5',
    name: 'mfe',
    exposes: [{ key: './Home', outFileName: 'home.js' }],
    shared: [
      {
        singleton: true,
        strictVersion: true,
        requiredVersion: '^1.0.0',
        packageName: 'lib',
        entries: { lib: 'lib.js', 'lib/x': 'lib_x.js' },
      },
    ],
    ...(chunkImports && { chunkImports }),
  });

  // The stem would be one more key in the owner's scope, shadowing or shadowed by the package.
  it.each([['lib'], ['lib/x']])('fails when a bare chunk name equals the published %s', name => {
    expect(() => assertNoChunkNameCollision(config(), info({ [name]: 'c.js' }))).toThrow(
      `The chunk 'c.js' is imported as '${name}', which is also a shared, mapped or external name`
    );
  });

  it('fails when a bare chunk name equals an external', () => {
    expect(() => assertNoChunkNameCollision(config(['c']), info({ c: 'c.js' }))).toThrow(
      "imported as 'c'"
    );
  });

  // Equality only: a wildcard external never covers a chunk. A relative import is no import map key.
  it.each([
    ['a bare chunk under a wildcard external', { c: 'c.js' }, ['*']],
    ['a relative chunk', undefined, ['lib']],
  ])('accepts %s', (_name, chunkImports, externals) => {
    expect(() => assertNoChunkNameCollision(config(externals), info(chunkImports))).not.toThrow();
  });
});
