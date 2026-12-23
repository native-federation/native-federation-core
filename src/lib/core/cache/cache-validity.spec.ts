import { describe, expect, it } from 'vitest';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import type { NormalizedSharedDependenciesConfig } from '../../domain/config/dependency-config.contract.js';
import type { CacheMetadata } from './cache-persistence.js';
import {
  dependenciesCore,
  dependencyRootsCore,
  keptBareImportsCore,
  staleCacheReason,
  type Dependencies,
} from './cache-validity.js';

describe('keptBareImportsCore', () => {
  const mem = createMemoryIo()
    .setFile(
      '/b/entry.js',
      [
        "import { a } from '@scope/ui/button';",
        "import 'rxjs';",
        "import fs from 'fs';",
        "import './local.js';",
        "export const lazy = () => import('lazy-lib');",
      ].join('\n')
    )
    .setFile('/b/entry.js.map', '{}');

  it('records only the bare imports `bareImports` kept, including dynamic ones', () => {
    expect(
      keptBareImportsCore(mem, '/b', ['entry.js', 'entry.js.map'], ['@scope/*', 'rxjs', 'lazy-lib'])
    ).toEqual(['@scope/ui/button', 'lazy-lib', 'rxjs']);
  });

  // A node bundle keeps built-ins bare without being told; they must not pin the entry.
  it('leaves out what the bundler kept on its own', () => {
    expect(keptBareImportsCore(mem, '/b', ['entry.js'], ['rxjs'])).toEqual(['rxjs']);
  });

  // Skipping the file would drop its imports and let a stale cache entry through.
  // finalizeSharedOutputs parses every file first, so a bundle like this fails before it is cached.
  it('throws on a file the lexer cannot parse', () => {
    const io = createMemoryIo().setFile('/b/bad.js', 'import "rxjs"; )');
    expect(() => keptBareImportsCore(io, '/b', ['bad.js'], ['rxjs'])).toThrow();
  });
});

describe('dependenciesCore: installed', () => {
  // `<dir>: <version> <dependency>...`, one install per key.
  const tree = (installs: Record<string, string>) => {
    const mem = createMemoryIo();
    for (const [dir, [version, ...deps]] of Object.entries(installs).map(
      ([dir, text]) => [dir, text.split(' ')] as const
    )) {
      const name = dir.slice(dir.lastIndexOf('node_modules/') + 'node_modules/'.length);
      const dependencies = Object.fromEntries(deps.map(dep => [dep, '*']));
      mem.setFile(`${dir}/package.json`, JSON.stringify({ name, version, dependencies }));
    }
    return mem;
  };
  const edges = (mem: ReturnType<typeof tree>, ws = '/ws', bareImports: string[] = []) =>
    dependenciesCore(
      mem,
      { foo: { packageJson: `${ws}/node_modules/foo/package.json` } },
      bareImports,
      createPackageJsonRepository(mem)
    ).installed;

  it('lists each dependency under the package that resolves it, up to a name kept bare', () => {
    const mem = tree({
      '/ws/node_modules/foo': '1.0.0 a b kept gone',
      '/ws/node_modules/a': '1.0.0 b',
      '/ws/node_modules/a/node_modules/b': '2.0.0',
      '/ws/node_modules/b': '1.0.0 foo',
      '/ws/node_modules/kept': '1.0.0 behind',
    });
    expect(edges(mem, '/ws', ['kept'])).toEqual([
      'a@1.0.0 > b@2.0.0',
      'b@1.0.0 > foo',
      'foo > a@1.0.0',
      'foo > b@1.0.0',
      'foo > gone@missing',
    ]);
  });

  // a, b and c each nest a copy of mid 1.0.0; only what those copies resolve differs.
  const copies = (ws: string, tinies: string[]) =>
    tree({
      [`${ws}/node_modules/foo`]: '1.0.0 a b c',
      ...Object.fromEntries(
        ['a', 'b', 'c'].flatMap((name, i) => {
          const dir = `${ws}/node_modules/${name}`;
          return [
            [dir, '1.0.0 mid'],
            [`${dir}/node_modules/mid`, '1.0.0 tiny'],
            [`${dir}/node_modules/mid/node_modules/tiny`, tinies[i]!],
          ];
        })
      ),
    });

  it.each([
    { title: 'one copy gets another version', tinies: ['1.0.0', '1.0.1', '1.0.1'] },
    { title: 'two copies swap what they get', tinies: ['1.0.0', '1.0.1', '1.0.0'] },
  ])('tells copies of one version apart: $title', ({ tinies }) => {
    const before = edges(copies('/ws', ['1.0.0', '1.0.0', '1.0.1']));
    const after = edges(copies('/ws', tinies));
    expect(after).not.toEqual(before);
    expect(after).toContain('mid@1.0.0#2 > tiny@1.0.1');
  });

  // Deduplicating changes no version, but how many instances the bundle holds.
  it('tells a deduplicated tree from one with two copies', () => {
    const installs = {
      '/ws/node_modules/foo': '1.0.0 a b',
      '/ws/node_modules/a': '1.0.0 tiny',
      '/ws/node_modules/b': '1.0.0 tiny',
      '/ws/node_modules/tiny': '1.0.0',
    };
    const twice = tree({ ...installs, '/ws/node_modules/b/node_modules/tiny': '1.0.0' });
    expect(edges(twice)).not.toEqual(edges(tree(installs)));
  });

  it('gives one list whatever order the names are declared in', () => {
    const named = (deps: string) =>
      tree({
        '/ws/node_modules/foo': `1.0.0 ${deps}`,
        '/ws/node_modules/a': '1.0.0 tiny',
        '/ws/node_modules/a/node_modules/tiny': '1.0.0',
        '/ws/node_modules/b': '1.0.0 tiny',
        '/ws/node_modules/tiny': '1.0.0',
      });
    expect(edges(named('b a'))).toEqual(edges(named('a b')));
  });

  it('gives one tree one list, wherever the workspace sits', () => {
    const tinies = ['1.0.0', '1.0.0', '1.0.1'];
    expect(edges(copies('/elsewhere/app', tinies), '/elsewhere/app')).toEqual(
      edges(copies('/ws', tinies))
    );
  });

  // pnpm's store folder names carry peer hashes that change without a version changing.
  it('leaves store paths out, and opens a package linked twice once', () => {
    const linked = (suffix: string) => {
      const store = (name: string) =>
        `/ws/node_modules/.pnpm/${name}@1.0.0${suffix}/node_modules/${name}`;
      const mem = tree({
        [store('foo')]: '1.0.0 a b',
        [store('a')]: '1.0.0 tiny',
        [store('b')]: '1.0.0 tiny',
        [store('tiny')]: '1.0.0 a',
      });
      const link = (from: string, name: string) =>
        mem.setSymlink(`${from}/node_modules/${name}`, store(name));
      link('/ws', 'foo');
      const beside = (name: string) => store(name).replace(/\/node_modules\/[^/]+$/, '');
      for (const name of ['a', 'b']) link(beside('foo'), name);
      for (const name of ['a', 'b']) link(beside(name), 'tiny');
      link(beside('tiny'), 'a');
      return edges(mem);
    };
    expect(linked('')).toEqual([
      'a@1.0.0 > tiny@1.0.0',
      'b@1.0.0 > tiny@1.0.0',
      'foo > a@1.0.0',
      'foo > b@1.0.0',
      'tiny@1.0.0 > a@1.0.0',
    ]);
    expect(linked('_react@19.0.0')).toEqual(linked(''));
  });

  // A layered graph where every package depends on every one of the next layer has 3^12 paths.
  it('grows with the dependencies, not with the paths through them', () => {
    const installs: Record<string, string> = { '/ws/node_modules/foo': '1.0.0 l0a l0b l0c' };
    for (let layer = 0; layer < 12; layer++) {
      for (const x of ['a', 'b', 'c']) {
        const next = layer < 11 ? ['a', 'b', 'c'].map(y => ` l${layer + 1}${y}`).join('') : '';
        installs[`/ws/node_modules/l${layer}${x}`] = `1.0.0${next}`;
      }
    }
    expect(edges(tree(installs))).toHaveLength(3 + 11 * 9);
  });

  it('walks a package whose subpaths the bare names do not cover', () => {
    const mem = tree({ '/ws/node_modules/foo': '1.0.0 a-ui', '/ws/node_modules/a-ui': '1.0.0' });
    expect(edges(mem, '/ws', ['*-ui'])).toEqual(['foo > a-ui@1.0.0']);
    for (const name of ['a-ui', 'a-*', '*']) expect(edges(mem, '/ws', [name])).toEqual([]);
  });

  it('skips a dependency without a name', () => {
    const mem = tree({ '/ws/node_modules/foo': '1.0.0 a', '/ws/node_modules/a': '1.0.0' });
    mem.setFile(
      '/ws/node_modules/foo/package.json',
      '{"name":"foo","dependencies":{"":"1","/x":"1","a":"1"}}'
    );
    expect(edges(mem)).toEqual(['foo > a@1.0.0']);
  });

  it('records a package.json nothing may read under one label', () => {
    const mem = tree({ '/ws/node_modules/foo': '1.0.0 a b', '/ws/node_modules/a': '1.0.0' });
    mem.setFile('/ws/node_modules/b/package.json', '{"name":"b","version":"1.0.0"}');
    const deny =
      <T>(read: (file: string) => T) =>
      (file: string): T => {
        if (file.includes('/b/')) throw new Error('EACCES');
        return read(file);
      };
    const locked = { ...mem, readText: deny(mem.readText), readBytes: deny(mem.readBytes) };
    expect(edges(locked)).toEqual(['foo > a@1.0.0', 'foo > b@unreadable:no access']);
  });

  it.each(['{ oops', '', 'null'])('records the unreadable package.json %j by its content', text => {
    const broken = (content: string) =>
      edges(
        tree({
          '/ws/node_modules/foo': '1.0.0 bad tiny',
          '/ws/node_modules/tiny': '1.0.0',
        }).setFile('/ws/node_modules/bad/package.json', content)
      );
    expect(broken(text)).toEqual([
      expect.stringMatching(/^foo > bad@unreadable:/),
      'foo > tiny@1.0.0',
    ]);
    expect(broken(text)).toEqual(broken(text));
    expect(broken(`${text} `)).not.toEqual(broken(text));
  });
});

describe('dependencyRootsCore', () => {
  const rootOf = (files: Record<string, string>, pkg: object) => {
    const mem = createMemoryIo();
    for (const [file, text] of Object.entries(files)) mem.setFile(file, text);
    const packages = { vend: pkg } as unknown as NormalizedSharedDependenciesConfig;
    return dependencyRootsCore(packages, createPackageJsonRepository(mem))['vend']!.packageJson;
  };
  const custom = (file: string) => ({ custom: { file } });
  const DECLARES = '{"dependencies":{"tiny":"1"}}';

  it('takes the package.json a package is read from', () => {
    expect(rootOf({}, { packageJson: '/ws/node_modules/foo/package.json' })).toBe(
      '/ws/node_modules/foo/package.json'
    );
  });

  it('takes the nearest one that declares dependencies for a custom entry', () => {
    const files = {
      '/ws/package.json': DECLARES,
      '/ws/vendor/x/package.json': DECLARES,
      '/ws/vendor/x/esm/package.json': '{"type":"module"}',
      '/ws/vendor/broken/package.json': '{ oops',
    };
    expect(rootOf(files, custom('/ws/vendor/x/esm/v.js'))).toBe('/ws/vendor/x/package.json');
    expect(rootOf(files, custom('/ws/vendor/broken/v.js'))).toBe('/ws/package.json');
    expect(rootOf({}, custom('/ws/vendor/v.js'))).toBeUndefined();
  });

  // Above it only the app's package.json is left, whose dependencies the package cannot import.
  it('stops at node_modules for a custom entry inside an installed package', () => {
    const files = {
      '/ws/package.json': DECLARES,
      '/ws/node_modules/foo/package.json': '{"name":"foo"}',
      '/ws/node_modules/@s/foo/package.json': '{"name":"@s/foo"}',
      '/ws/node_modules/bar/package.json': DECLARES,
    };
    expect(rootOf(files, custom('/ws/node_modules/foo/esm/x.js'))).toBeUndefined();
    expect(rootOf(files, custom('/ws/node_modules/@s/foo/x.js'))).toBeUndefined();
    expect(rootOf(files, custom('/ws/node_modules/bar/esm/x.js'))).toBe(
      '/ws/node_modules/bar/package.json'
    );
  });
});

describe('dependenciesCore: names', () => {
  it('follows dependencies, peers and optional deps, resolving nested installs first', () => {
    const mem = createMemoryIo()
      .setFile(
        '/ws/node_modules/foo/package.json',
        '{"dependencies":{"bar":"1"},"peerDependencies":{"@scope/peer":"1"}}'
      )
      .setFile(
        '/ws/node_modules/foo/node_modules/bar/package.json',
        '{"dependencies":{"deep":"1"}}'
      )
      .setFile('/ws/node_modules/bar/package.json', '{"dependencies":{"wrong":"1"}}')
      .setFile('/ws/node_modules/@scope/peer/package.json', '{"optionalDependencies":{"opt":"1"}}')
      .setFile('/ws/node_modules/deep/package.json', '{"dependencies":{"foo":"1"}}');

    const { names } = dependenciesCore(
      mem,
      { 'foo/sub': { packageJson: '/ws/node_modules/foo/package.json' } },
      [],
      createPackageJsonRepository(mem)
    );

    // `opt` is not installed but is still a name the bundle may import; `wrong` is never reached.
    expect([...names].sort()).toEqual(['@scope/peer', 'bar', 'deep', 'foo', 'opt']);
  });

  // pnpm links only direct dependencies into the project's node_modules; foo's own dependency
  // bar lives next to foo's store copy and is reachable only from foo's real path.
  it('resolves dependencies from the real path of a pnpm-linked package', () => {
    const store = '/ws/node_modules/.pnpm';
    const mem = createMemoryIo()
      .setFile(`${store}/foo@1.0.0/node_modules/foo/package.json`, '{"dependencies":{"bar":"1"}}')
      .setFile(`${store}/bar@1.0.0/node_modules/bar/package.json`, '{"dependencies":{"deep":"1"}}')
      .setFile(`${store}/deep@1.0.0/node_modules/deep/package.json`, '{}')
      .setSymlink('/ws/node_modules/foo', `${store}/foo@1.0.0/node_modules/foo`)
      .setSymlink(`${store}/foo@1.0.0/node_modules/bar`, `${store}/bar@1.0.0/node_modules/bar`)
      .setSymlink(`${store}/bar@1.0.0/node_modules/deep`, `${store}/deep@1.0.0/node_modules/deep`);

    const { names } = dependenciesCore(
      mem,
      { foo: { packageJson: '/ws/node_modules/foo/package.json' } },
      [],
      createPackageJsonRepository(mem)
    );

    expect([...names].sort()).toEqual(['bar', 'deep', 'foo']);
  });

  it('names a root without a package.json, and reads nothing for it', () => {
    const mem = createMemoryIo();
    expect(dependenciesCore(mem, { foo: {} }, [], createPackageJsonRepository(mem))).toEqual({
      installed: [],
      names: new Set(['foo']),
    });
  });

  it.each(['foo', 'bar'])('names the package.json of %s when it cannot be parsed', name => {
    const file = `/ws/node_modules/${name}/package.json`;
    const mem = createMemoryIo()
      .setFile('/ws/node_modules/foo/package.json', '{"dependencies":{"bar":"1"}}')
      .setFile(file, '{ truncated');
    const roots = { foo: { packageJson: '/ws/node_modules/foo/package.json' } };
    const repo = createPackageJsonRepository(mem);
    expect(dependenciesCore(mem, roots, [], repo).unreadable).toBe(file);
  });
});

describe('staleCacheReason', () => {
  const BUILT = ['rxjs', '@angular/core'];
  const meta = (fields: Partial<CacheMetadata>): CacheMetadata => ({
    checksum: 'x',
    entries: {},
    files: [],
    chunks: [],
    builtBareImports: BUILT,
    keptBareImports: ['rxjs/operators', '@angular/core'],
    loadedForNames: false,
    installedDependencies: ['foo > bar@1.0.0'],
    ...fields,
  });
  const walked = (fields: Partial<Dependencies> = {}): Dependencies => ({
    installed: ['foo > bar@1.0.0'],
    names: new Set(),
    ...fields,
  });
  const none = () => walked();
  const stale = (
    metadata: CacheMetadata,
    bareImports: string[],
    dependencies: (stopAt: readonly string[]) => Dependencies,
    expectsAdapterData?: boolean
  ) => staleCacheReason(metadata, bareImports, dependencies, expectsAdapterData);

  it('accepts the list it was built against, in any order', () => {
    expect(stale(meta({}), ['@angular/core', 'rxjs'], none)).toBeUndefined();
  });

  it('rejects an entry whose import is no longer covered', () => {
    expect(stale(meta({}), ['rxjs'], none)).toMatch(/'@angular\/core'/);
  });

  it('accepts a wildcard that still covers the import', () => {
    expect(stale(meta({}), ['rxjs', '@angular/*'], none)).toBeUndefined();
  });

  it('rejects a new bare import only when the entries reach its package', () => {
    const reach = () => walked({ names: new Set(['@angular/common']) });
    const current = ['rxjs', '@angular/core', '@angular/common/http'];
    expect(stale(meta({}), current, reach)).toMatch(/'@angular\/common\/http'/);
    expect(stale(meta({}), [...current.slice(0, 2), 'other'], reach)).toBeUndefined();
  });

  it('rejects an entry once an installed dependency appears, repeats, changes or goes', () => {
    const installed = (...now: string[]) =>
      stale(meta({}), ['rxjs', '@angular/core'], () => walked({ installed: now }));
    expect(installed('foo > bar@1.0.0', 'foo > baz@1.0.0')).toMatch(/baz@1\.0\.0/);
    expect(installed('foo > bar@1.0.0', 'foo > bar@1.0.0')).toMatch(/bar@1\.0\.0/);
    expect(installed('foo > bar@1.0.1')).toMatch(/bar@1\.0\.1/);
    expect(installed()).toMatch(/bar@1\.0\.0/);
  });

  // With today's names a package that is no longer kept bare would look newly installed. The
  // second walk stops nowhere, and runs only when a name was added.
  it.each([
    { title: 'the names it was built against', loaded: false, current: [], walks: [BUILT] },
    { title: 'none for one core loaded', loaded: true, current: [], walks: [[]] },
    { title: 'none for an added name', loaded: false, current: ['new'], walks: [BUILT, []] },
  ])('walks up to $title', ({ loaded, current, walks }) => {
    const given: (readonly string[])[] = [];
    stale(meta({ loadedForNames: loaded }), ['rxjs', '@angular/core', ...current], stopAt => {
      given.push(stopAt);
      return walked();
    });
    expect(given).toEqual(walks);
  });

  it('rejects the entry when its dependencies cannot be read', () => {
    const broken = () => walked({ unreadable: '/ws/node_modules/foo/package.json' });
    expect(stale(meta({}), ['rxjs', '@angular/core'], broken)).toBeUndefined();
    expect(stale(meta({}), ['rxjs', '@angular/core', 'new'], broken)).toMatch(/could not be read/);
  });

  // An entry from before the adapter provided the data would otherwise serve none, silently.
  it('rejects an entry without adapter data only when the adapter provides it', () => {
    const current = ['rxjs', '@angular/core'];
    expect(stale(meta({}), current, none, true)).toMatch(/cacheData/);
    expect(stale(meta({}), current, none)).toBeUndefined();
    expect(stale(meta({ adapterData: null }), current, none, true)).toBeUndefined();
  });
});
