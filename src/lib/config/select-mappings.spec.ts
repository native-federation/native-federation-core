import { describe, expect, it } from 'vitest';
import * as path from 'path';
import {
  assertOneSpecifierPerFile,
  groupMappingPackages,
  mappingEntryOf,
  mappingTable,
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
  // An extensionless path never matched the file the analysis reports, so the mapping was pruned
  // and inlined. A folder must stay a folder: everything under it belongs to the mapping.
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
        version: '3.0.0',
        secondaries: { exclude: ['@org/data/x'] },
        entries: { '@org/data/core': 'libs/core', '@org/data/http': 'libs/http' },
      },
    };
    expect(group({ '@org/data/core': '/c.ts', '@org/data/http': '/h.ts' }, packages)).toEqual({
      '@org/data': {
        singleton: true,
        strictVersion: true,
        version: '3.0.0',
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

  // `build: 'package'` is the only value, so the normalized package leaves it out.
  it('keeps a written strictVersion: false and chunks, and drops build', () => {
    const packages = {
      '@org/ui': {
        strictVersion: false,
        build: 'package' as const,
        chunks: false,
        entries: { '@org/ui': 'x' },
      },
    };
    expect(group({ '@org/ui': '/ui.ts' }, packages)['@org/ui']).toEqual({
      singleton: true,
      strictVersion: false,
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
      "'@org/ui' and '@legacy/ui' both map to libs/ui/index.ts; skip one."
    );
  });

  it('names every specifier on the file', () => {
    const file = path.join(ROOT, 'libs/ui/index.ts');
    expect(() =>
      assertOneSpecifierPerFile({ '@a/ui': file, '@b/ui': file, '@c/ui': file }, ROOT)
    ).toThrow("'@a/ui', '@b/ui' and '@c/ui' all map to libs/ui/index.ts; skip all but one.");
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
