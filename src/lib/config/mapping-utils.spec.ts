import { describe, expect, it } from 'vitest';
import { mappingEntries } from './mapping-utils.js';
import { mappingPackages } from './__test-helpers__/mapping-packages.js';

describe('mappingEntries', () => {
  it('flattens each entry with its package, in package order', () => {
    const packages = mappingPackages(
      { '@z/a': '/a.ts', '@org/ui/b': '/b.ts', '@org/ui/a': '/ua.ts' },
      { '@org/ui': { entries: { '@org/ui/a': 'ua', '@org/ui/b': 'b' } } }
    );
    expect(mappingEntries(packages)).toEqual([
      { specifier: '@z/a', entryPoint: '/a.ts', packageName: '@z/a', package: packages['@z/a'] },
      {
        specifier: '@org/ui/b',
        entryPoint: '/b.ts',
        packageName: '@org/ui',
        package: packages['@org/ui'],
      },
      {
        specifier: '@org/ui/a',
        entryPoint: '/ua.ts',
        packageName: '@org/ui',
        package: packages['@org/ui'],
      },
    ]);
  });

  it('flattens nothing to nothing', () => {
    expect(mappingEntries({})).toEqual([]);
  });
});
