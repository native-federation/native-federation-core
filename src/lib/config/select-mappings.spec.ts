import { describe, expect, it } from 'vitest';
import * as path from 'path';
import {
  assertOneSpecifierPerFile,
  groupMappingPackages,
  mappingEntryOf,
  mappingTable,
  moduleFileOf,
} from './select-mappings.js';
import type { MappingPackageConfig } from '../domain/config/federation-config.contract.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';

const ROOT = path.resolve('/ws');
type Packages = Record<string, MappingPackageConfig>;

describe('mappingEntryOf', () => {
  const lookup = (packages: Packages, specifier: string) => {
    const match = mappingEntryOf(packages)(specifier);
    return match && { key: match.key, path: match.path, packageName: match.packageName };
  };

  it('picks an exact key over a * key that also matches', () => {
    const packages = {
      '@org/ui/*': { entries: { '@org/ui/*': 'libs/ui/*' } },
      '@org/ui/button': { entries: { '@org/ui/button': 'libs/other/button.ts' } },
    };
    expect(lookup(packages, '@org/ui/button')).toEqual({
      key: '@org/ui/button',
      path: 'libs/other/button.ts',
      packageName: '@org/ui/button',
    });
  });

  it.each([['as listed'], ['reversed']])('picks the longer prefix before *, keys %s', order => {
    const entries: Array<[string, MappingPackageConfig]> = [
      ['@org/*', { entries: { '@org/*': 'libs/*/index.ts' } }],
      ['@org/ui/*', { entries: { '@org/ui/*': 'libs/ui/src/*' } }],
    ];
    const packages = Object.fromEntries(order === 'as listed' ? entries : entries.reverse());
    expect(lookup(packages, '@org/ui/button')).toEqual({
      key: '@org/ui/*',
      path: 'libs/ui/src/button',
      packageName: '@org/ui/button',
    });
  });

  // Two keys with one prefix length both match '@a/fx': key order decides, as in TypeScript.
  it.each([
    [['@a/*', '@a/*x'], '@a/*'],
    [['@a/*x', '@a/*'], '@a/*x'],
  ])('breaks a tie by key order: %j picks %s', (order, winner) => {
    const packages = Object.fromEntries(order.map(key => [key, { entries: { [key]: 'libs/*' } }]));
    expect(lookup(packages, '@a/fx')?.key).toBe(winner);
  });

  it('gives an entry of a literal package key that package, a * key the specifier', () => {
    const packages = {
      '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts', '@org/ui/*': 'libs/ui/*' } },
      '@org/*': { entries: { '@org/*': 'libs/*' } },
    };
    expect(lookup(packages, '@org/ui/table')?.packageName).toBe('@org/ui');
    expect(lookup(packages, '@org/data')?.packageName).toBe('@org/data');
  });

  // A `*` packages key is exhaustive, whatever its entries hold.
  it('makes every match of a * packages key a package of its own', () => {
    const packages = {
      '@ui/*': { entries: { '@ui/a': 'libs/a/index.ts', '@ui/*': 'libs/ui/*' } },
    };
    expect(lookup(packages, '@ui/a')).toEqual({
      key: '@ui/a',
      path: 'libs/a/index.ts',
      packageName: '@ui/a',
    });
    expect(lookup(packages, '@ui/b')?.packageName).toBe('@ui/b');
  });

  it('matches nothing outside its entries', () => {
    expect(lookup({ '@org/ui': { entries: { '@org/ui': 'x' } } }, '@org/uix')).toBeUndefined();
  });
});

describe('mappingTable', () => {
  // An extensionless path would never match the file the analysis reports, so the mapping would be
  // pruned and inlined. A folder must stay a folder: everything under it belongs to the mapping.
  it('adds the extension to a path that names no file or folder, and leaves a folder alone', () => {
    const io = createMemoryIo()
      .setFile(path.join(ROOT, 'libs/noext/index.ts'), '')
      .setFile(path.join(ROOT, 'libs/dir/index.ts'), '');
    const packages = {
      '@p/noext': { entries: { '@p/noext': 'libs/noext/index' } },
      '@p': { entries: { '@p/dir': 'libs/dir', '@p/w/*': 'libs/w/*' } },
    };

    expect(mappingTable(io, packages, ROOT)).toEqual({
      '@p/noext': path.join(ROOT, 'libs/noext/index.ts'),
      '@p/dir': path.join(ROOT, 'libs/dir'),
      '@p/w/*': path.join(ROOT, 'libs/w/*'),
    });
  });

  it('takes an absolute path as is', () => {
    const io = createMemoryIo();
    const file = path.resolve('/elsewhere/lib.ts');
    expect(mappingTable(io, { lib: { entries: { lib: file } } }, ROOT)).toEqual({ lib: file });
  });
});

describe('moduleFileOf', () => {
  const ESM = 'export {};';
  const CJS = 'exports.a = 1;';

  // `files` are relative to dist/ui, the path the mapping names.
  function fileOf(fields: object | string, files: Record<string, string>): string | null {
    const io = createMemoryIo();
    const all = {
      'package.json': typeof fields === 'string' ? fields : JSON.stringify(fields),
      ...files,
    };
    for (const [file, text] of Object.entries(all)) {
      io.setFile(path.join(ROOT, 'dist/ui', file), text);
    }
    return moduleFileOf(io, ROOT, 'dist/ui');
  }
  const inFolder = (file: string) => path.join(ROOT, 'dist/ui', file);

  const DUAL = {
    'index.js': CJS,
    'umd.js': CJS,
    'ui.cjs': CJS,
    'ui.js': ESM,
    'node.js': ESM,
    'web.js': ESM,
  };
  it.each<[string, object, string]>([
    ['exports', { exports: { '.': { import: './web.js' } }, module: 'ui.js' }, 'web.js'],
    ['exports for the browser', { exports: { node: './node.js', browser: './web.js' } }, 'web.js'],
    ['browser before module', { browser: 'web.js', module: 'ui.js' }, 'web.js'],
    ['module before main', { module: 'ui.js', main: 'node.js' }, 'ui.js'],
    ['the ES half of a dual library', { module: 'ui.js', main: 'ui.cjs' }, 'ui.js'],
    ['module when browser is a UMD file', { browser: 'umd.js', module: 'ui.js' }, 'ui.js'],
    ['module when browser is a map', { browser: { fs: false }, module: 'ui.js' }, 'ui.js'],
    ['main when module is not built', { module: 'gone.js', main: 'ui.js' }, 'ui.js'],
  ])('takes the first ES module a package.json names: %s', (_, fields, expected) => {
    expect(fileOf(fields, DUAL)).toBe(inFolder(expected));
  });

  it('takes a source index file before the built file a package.json names', () => {
    const files = { 'index.ts': '', 'dist/ui.js': ESM };
    expect(fileOf({ main: 'dist/ui.js' }, files)).toBe(inFolder('index.ts'));
  });

  it.each<[string, object]>([
    ['names nothing', {}],
    ['names a file that is not built', { main: 'gone.js' }],
    ['names only CommonJS', { main: 'ui.cjs' }],
    ['names no script', { main: 'ui.scss' }],
  ])('takes the script index file when the package.json %s', (_, fields) => {
    const files = { 'index.js': ESM, 'ui.cjs': CJS, 'ui.scss': '' };
    expect(fileOf(fields, files)).toBe(inFolder('index.js'));
  });

  // Shared, it would lose its named exports. The syntax decides, since `type` can be wrong here.
  it.each<[string, object, Record<string, string>]>([
    ['one', { main: 'ui.js' }, { 'ui.js': CJS }],
    [
      'one in a commonjs folder of a module package',
      { type: 'module', main: 'cjs/ui.js' },
      { 'cjs/package.json': '{ "type": "commonjs" }', 'cjs/ui.js': CJS },
    ],
  ])('finds no file for a CommonJS-only library: %s', (_, fields, files) => {
    expect(fileOf(fields, files)).toBeNull();
  });

  // As built Angular libraries lay out their secondary entry points.
  it('takes a file in a folder beside it', () => {
    const files = { '../fesm2022/ui-button.mjs': ESM };
    const fields = { module: '../fesm2022/ui-button.mjs' };
    expect(fileOf(fields, files)).toBe(path.join(ROOT, 'dist/fesm2022/ui-button.mjs'));
  });

  it('takes a file beside the folder before what is in it', () => {
    const files = { '../ui.js': '', 'main.js': ESM };
    expect(fileOf({ main: 'main.js' }, files)).toBe(path.join(ROOT, 'dist/ui.js'));
  });

  it('names the package.json it cannot read', () => {
    expect(() => fileOf('{', {})).toThrow(`Could not read ${inFolder('package.json')}`);
  });

  describe('through node_modules', () => {
    const LINK = 'node_modules/@org/ui';
    // The package lies in `real`, seen from `root` as node_modules/@org/ui.
    const linked = (real: string, root = ROOT) => {
      const io = createMemoryIo()
        .setFile(path.resolve(real, 'package.json'), '{ "main": "src/ui.ts" }')
        .setFile(path.resolve(real, 'src/ui.ts'), '');
      if (path.resolve(real) !== path.join(root, LINK)) io.setSymlink(path.join(root, LINK), real);
      return (entry: string) => moduleFileOf(io, root, entry);
    };

    it('finds a workspace library that is linked there', () => {
      expect(linked('/ws/libs/ui')(LINK)).toBe(path.join(ROOT, LINK, 'src/ui.ts'));
    });

    it.each([
      ['in the workspace', `/ws/${LINK}`],
      ['in a store', `/ws/node_modules/.pnpm/ui@1.0.0/${LINK}`],
    ])('finds no installed package, %s', (_, real) => {
      const fileAt = linked(real);
      expect(fileAt(LINK)).toBeNull();
      expect(fileAt(`${LINK}/src/ui.ts`)).toBeNull();
    });

    it('finds a library of a workspace that lies in node_modules itself', () => {
      const root = path.resolve('/home/node_modules/app');
      expect(linked('/home/node_modules/app/libs/ui', root)('libs/ui')).toBe(
        path.join(root, 'libs/ui/src/ui.ts')
      );
    });
  });
});

describe('groupMappingPackages', () => {
  const group = (mappings: Record<string, string>, packages: Packages) =>
    groupMappingPackages(mappings, mappingEntryOf(packages));

  describe('shareScope', () => {
    const scopeOf = (cfg: Partial<MappingPackageConfig>, shareScope?: string) =>
      groupMappingPackages(
        { '@org/a': '/a.ts' },
        mappingEntryOf({ '@org/a': { ...cfg, entries: { '@org/a': 'libs/a' } } }),
        shareScope
      )['@org/a']!.shareScope;

    it('writes the top-level scope onto a package that sets none', () => {
      expect(scopeOf({}, 'x')).toBe('x');
    });

    it("prefers the package's own scope", () => {
      expect(scopeOf({ shareScope: 'y' }, 'x')).toBe('y');
    });

    it("lets a package's shareScope: '' inherit the top-level scope", () => {
      expect(scopeOf({ shareScope: '' }, 'x')).toBe('x');
    });

    it('writes no scope when both are empty', () => {
      expect(scopeOf({ shareScope: '' })).toBeUndefined();
    });
  });

  it('gives an entry of a literal key that package, with its config', () => {
    const packages = {
      '@org/data': {
        requiredVersion: { version: '3.0.0' },
        secondaries: { exclude: ['@org/data/x'] },
        entries: { '@org/data/core': 'libs/core', '@org/data/http': 'libs/http' },
      },
    };
    expect(group({ '@org/data/core': '/c.ts', '@org/data/http': '/h.ts' }, packages)).toEqual({
      '@org/data': {
        singleton: true,
        strictVersion: true,
        requiredVersion: { version: '3.0.0' },
        entryPoints: { '@org/data/core': '/c.ts', '@org/data/http': '/h.ts' },
      },
    });
  });

  it('gives each match of a * key a package of its own, with the key config', () => {
    const packages = {
      '@org/ui/*': { chunks: false, entries: { '@org/ui/*': 'x/*' } },
    };
    expect(group({ '@org/ui/a': '/a.ts', '@org/ui/b': '/b.ts' }, packages)).toEqual({
      '@org/ui/a': {
        singleton: true,
        strictVersion: true,
        chunks: false,
        entryPoints: { '@org/ui/a': '/a.ts' },
      },
      '@org/ui/b': {
        singleton: true,
        strictVersion: true,
        chunks: false,
        entryPoints: { '@org/ui/b': '/b.ts' },
      },
    });
  });

  it('keeps a written strictVersion: false, build, pool and chunks', () => {
    const packages = {
      '@org/ui': {
        strictVersion: false,
        build: 'pool' as const,
        pool: 'p',
        chunks: false,
        entries: { '@org/ui': 'x' },
      },
    };
    expect(group({ '@org/ui': '/ui.ts' }, packages)['@org/ui']).toEqual({
      singleton: true,
      strictVersion: false,
      build: 'pool',
      pool: 'p',
      chunks: false,
      entryPoints: { '@org/ui': '/ui.ts' },
    });
  });

  // Bundle entry order and chunk order follow it.
  it('orders packages by their first entry, entries as given', () => {
    const packages = {
      '@z/a': { entries: { '@z/a': 'a' } },
      '@org/ui': { entries: { '@org/ui/a': 'ua', '@org/ui/b': 'b' } },
      '@a/z': { entries: { '@a/z': 'z' } },
    };
    const grouped = group(
      { '@z/a': '/a.ts', '@org/ui/b': '/b.ts', '@a/z': '/z.ts', '@org/ui/a': '/ua.ts' },
      packages
    );
    expect(Object.keys(grouped)).toEqual(['@z/a', '@org/ui', '@a/z']);
    expect(Object.keys(grouped['@org/ui']!.entryPoints)).toEqual(['@org/ui/b', '@org/ui/a']);
  });

  it('groups nothing to nothing', () => {
    expect(group({}, {})).toEqual({});
  });
});

describe('assertOneSpecifierPerFile', () => {
  it('throws for two specifiers on one file, naming both and the file', () => {
    const file = path.join(ROOT, 'libs/ui/index.ts');
    expect(() => assertOneSpecifierPerFile({ '@org/ui': file, '@legacy/ui': file }, ROOT)).toThrow(
      "'@org/ui' and '@legacy/ui' both map to libs/ui/index.ts. Import it by one name, and exclude any other the config publishes in `secondaries`."
    );
  });

  it('names every specifier on the file', () => {
    const file = path.join(ROOT, 'libs/ui/index.ts');
    expect(() =>
      assertOneSpecifierPerFile({ '@a/ui': file, '@b/ui': file, '@c/ui': file }, ROOT)
    ).toThrow(
      "'@a/ui', '@b/ui' and '@c/ui' all map to libs/ui/index.ts. Import it by one name, and exclude any other the config publishes in `secondaries`."
    );
  });

  it('passes specifiers on distinct files', () => {
    expect(() =>
      assertOneSpecifierPerFile(
        { '@a': path.join(ROOT, 'a.ts'), '@b': path.join(ROOT, 'b.ts') },
        ROOT
      )
    ).not.toThrow();
  });
});

describe('mappingTable and moduleFileOf, on a disk that ignores case', () => {
  const ws = path.resolve('/ws');
  const f = (p: string) => path.join(ws, p);
  const io = createMemoryIo({ caseInsensitive: true })
    .setFile(f('libs/ui/index.ts'), '')
    .setDiskCase(f('libs'), f('libs'))
    .setDiskCase(f('libs/ui'), f('libs/ui'))
    .setDiskCase(f('libs/ui/index.ts'), f('libs/ui/index.ts'));

  it.each([
    ['Libs/UI/index.ts', 'libs/ui/index.ts'],
    ['Libs/UI/index', 'libs/ui/index.ts'],
    ['Libs/UI', 'libs/ui'],
    ['Libs/*/index.ts', 'libs/*/index.ts'],
  ])('spells the entry %s as %s', (entry, onDisk) => {
    expect(mappingTable(io, { ui: { entries: { '@org/ui': entry } } }, ws)).toEqual({
      '@org/ui': f(onDisk),
    });
  });

  it('spells the module of an entry as on disk', () => {
    expect(moduleFileOf(io, ws, 'Libs/UI')).toBe(f('libs/ui/index.ts'));
  });
});
