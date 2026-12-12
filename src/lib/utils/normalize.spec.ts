import { describe, expect, it } from 'vitest';
import {
  mappingBundleOf,
  nameHash,
  normalize,
  normalizePackageName,
  packageBundleOf,
  poolBundleOf,
  subpathOf,
} from './normalize.js';

describe('normalize', () => {
  it('converts backslashes to forward slashes', () => {
    expect(normalize('a\\b\\c')).toBe('a/b/c');
  });

  it('leaves the path untouched when trailingSlash is undefined', () => {
    expect(normalize('a/b/')).toBe('a/b/');
    expect(normalize('a/b///')).toBe('a/b///');
  });

  it('strips all trailing slashes when trailingSlash is false', () => {
    expect(normalize('a/b///', false)).toBe('a/b');
  });

  it('collapses to exactly one trailing slash when trailingSlash is true', () => {
    expect(normalize('a/b///', true)).toBe('a/b/');
    expect(normalize('a/b', true)).toBe('a/b/');
  });
});

describe('normalizePackageName', () => {
  it('replaces non-alphanumeric characters with underscores', () => {
    expect(normalizePackageName('foo.bar-baz')).toBe('foo_bar_baz');
  });

  it('strips a single leading underscore introduced by sanitization', () => {
    expect(normalizePackageName('@scope/pkg')).toBe('scope_pkg');
  });
});

it('subpathOf names the main entry "." and a secondary by its path under the package', () => {
  expect([subpathOf('p'), subpathOf('p/a/b'), subpathOf('@s/p'), subpathOf('@s/p/x')]).toEqual([
    '.',
    'a/b',
    '.',
    'x',
  ]);
});

describe('bundle names', () => {
  // Pinned: a bundle name is a cache key, so a changed hash rebuilds every cached bundle.
  it('D74: appends the hash of the JSON-encoded identity to its folded segment', () => {
    expect(nameHash('react')).toBe('58fd635c');
    expect(nameHash('["browser","react"]')).toBe('13d95522');
    expect(packageBundleOf('browser', 'react')).toBe('react-13d95522');
    expect(poolBundleOf('browser', 'Vendor')).toBe('vendor-ffcd0001');
    expect(mappingBundleOf('@foo/bar')).toBe('foo_bar-70cc7059');
  });

  // The platform is in the hash, so a browser and a node build keep their cache folders apart.
  it('D74: keeps the platforms apart', () => {
    expect(packageBundleOf('node', 'react')).toBe('react-fb0ebf56');
    expect(poolBundleOf('node', 'vendor')).not.toBe(poolBundleOf('browser', 'vendor'));
  });

  it('D74: keeps a package, a pool and a mapping of one name apart', () => {
    const names = [
      packageBundleOf('browser', 'vendor'),
      poolBundleOf('browser', 'vendor'),
      mappingBundleOf('vendor'),
    ];
    expect(new Set(names).size).toBe(3);
  });

  it('keeps names that fold alike apart, case included', () => {
    expect(packageBundleOf('browser', '@foo/bar')).not.toBe(packageBundleOf('browser', 'foo-bar'));
    expect(packageBundleOf('browser', 'Foo')).toBe('foo-a85a2f35');
    expect(packageBundleOf('browser', 'foo')).toBe('foo-8f533a15');
  });

  // Hashed as UTF-8 bytes, so the name is the same whatever the platform's string encoding.
  it('hashes a non-ASCII name by its UTF-8 bytes', () => {
    expect(nameHash('é')).not.toBe(nameHash('e'));
    expect(nameHash('é')).toMatch(/^[0-9a-f]{8}$/);
  });
});
