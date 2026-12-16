import { describe, expect, it } from 'vitest';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import type { CacheMetadata } from './cache-persistence.js';
import {
  inlinableDependenciesCore,
  keptBareImportsCore,
  staleCacheReason,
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

describe('inlinableDependenciesCore', () => {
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

    const { names } = inlinableDependenciesCore(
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

    const { names } = inlinableDependenciesCore(
      mem,
      { foo: { packageJson: '/ws/node_modules/foo/package.json' } },
      [],
      createPackageJsonRepository(mem)
    );

    expect([...names].sort()).toEqual(['bar', 'deep', 'foo']);
  });

  it('names a root without a package.json, and reads nothing for it', () => {
    const mem = createMemoryIo();
    const { names, installed } = inlinableDependenciesCore(
      mem,
      { foo: {} },
      [],
      createPackageJsonRepository(mem)
    );
    expect([...names]).toEqual(['foo']);
    expect(installed).toEqual([]);
  });

  it('throws on a package.json it cannot parse, for the caller to treat as stale', () => {
    const mem = createMemoryIo().setFile('/ws/node_modules/foo/package.json', '{ truncated');
    expect(() =>
      inlinableDependenciesCore(
        mem,
        { foo: { packageJson: '/ws/node_modules/foo/package.json' } },
        [],
        createPackageJsonRepository(mem)
      )
    ).toThrow();
  });

  it('lists each dependency under the package that resolves it, in one order', () => {
    const tree = (fields: string[]) => {
      const mem = createMemoryIo()
        .setFile(
          '/ws/node_modules/foo/package.json',
          JSON.stringify({
            name: 'foo',
            version: '1.0.0',
            dependencies: Object.fromEntries(fields.map(name => [name, '*'])),
          })
        )
        .setFile(
          '/ws/node_modules/a/package.json',
          '{"name":"a","version":"1.0.0","dependencies":{"b":"2"}}'
        )
        .setFile('/ws/node_modules/a/node_modules/b/package.json', '{"name":"b","version":"2.0.0"}')
        .setFile('/ws/node_modules/b/package.json', '{"name":"b","version":"1.0.0"}');
      const repo = createPackageJsonRepository(mem);
      return inlinableDependenciesCore(
        mem,
        { foo: { packageJson: '/ws/node_modules/foo/package.json' } },
        ['bare/*', 'kept'],
        repo
      ).installed;
    };

    expect(tree(['a', 'b', 'kept', 'gone'])).toEqual([
      'a@1.0.0 > b@2.0.0',
      'foo@1.0.0 > a@1.0.0',
      'foo@1.0.0 > b@1.0.0',
      'foo@1.0.0 > gone@missing',
    ]);
    expect(tree(['gone', 'kept', 'b', 'a'])).toEqual(tree(['a', 'b', 'kept', 'gone']));
  });
});

describe('staleCacheReason', () => {
  const meta = (fields: Partial<CacheMetadata>): CacheMetadata => ({
    checksum: 'x',
    entries: {},
    files: [],
    chunks: [],
    builtBareImports: ['rxjs', '@angular/core'],
    keptBareImports: ['rxjs/operators', '@angular/core'],
    installedDependencies: ['foo@1.0.0 > bar@1.0.0'],
    ...fields,
  });
  const reaching =
    (...names: string[]) =>
    () => ({ names: new Set(names), installed: ['foo@1.0.0 > bar@1.0.0'] });
  const none = reaching();

  it('accepts the list it was built against, in any order', () => {
    expect(staleCacheReason(meta({}), ['@angular/core', 'rxjs'], none)).toBeUndefined();
  });

  it('rejects an entry whose import is no longer covered', () => {
    expect(staleCacheReason(meta({}), ['rxjs'], none)).toMatch(/'@angular\/core'/);
  });

  it('accepts a wildcard that still covers the import', () => {
    expect(staleCacheReason(meta({}), ['rxjs', '@angular/*'], none)).toBeUndefined();
  });

  it('rejects a new bare import only when the entries reach its package', () => {
    const reach = reaching('@angular/common');
    const current = ['rxjs', '@angular/core', '@angular/common/http'];
    expect(staleCacheReason(meta({}), current, reach)).toMatch(/'@angular\/common\/http'/);
    expect(staleCacheReason(meta({}), [...current.slice(0, 2), 'other'], reach)).toBeUndefined();
  });

  it('rejects an entry once an installed dependency appears, changes or goes', () => {
    const installed = (...installed: string[]) =>
      staleCacheReason(meta({}), ['rxjs', '@angular/core'], () => ({
        names: new Set(),
        installed,
      }));
    expect(installed('foo@1.0.0 > bar@1.0.0', 'foo@1.0.0 > baz@1.0.0')).toMatch(/baz@1\.0\.0/);
    expect(installed('foo@1.0.0 > bar@1.0.1')).toMatch(/bar@1\.0\.1/);
    expect(installed()).toMatch(/bar@1\.0\.0/);
  });

  // With today's names a package that is no longer kept bare would look newly installed.
  it('walks with the names the entry was built against', () => {
    let walkedWith: readonly string[] = [];
    staleCacheReason(meta({}), ['rxjs', '@angular/*', 'new'], built => {
      walkedWith = built;
      return none();
    });
    expect(walkedWith).toEqual(['rxjs', '@angular/core']);
  });

  it('rejects the entry when its dependencies cannot be read', () => {
    const broken = () => {
      throw new Error('bad package.json');
    };
    expect(staleCacheReason(meta({}), ['rxjs', '@angular/core', 'new'], broken)).toMatch(
      /could not be read/
    );
  });

  // An entry from before the adapter provided the data would otherwise serve none, silently.
  it('rejects an entry without adapter data only when the adapter provides it', () => {
    const current = ['rxjs', '@angular/core'];
    expect(staleCacheReason(meta({}), current, none, true)).toMatch(/cacheData/);
    expect(staleCacheReason(meta({}), current, none)).toBeUndefined();
    expect(staleCacheReason(meta({ adapterData: null }), current, none, true)).toBeUndefined();
  });

  it('rejects an entry that could not record its installed dependencies', () => {
    expect(
      staleCacheReason(meta({ installedDependencies: undefined }), ['rxjs', '@angular/core'], none)
    ).toBeDefined();
  });
});
