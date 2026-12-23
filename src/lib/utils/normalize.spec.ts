import { describe, expect, it } from 'vitest';
import {
  mappingBundleOf,
  nameHash,
  normalize,
  normalizePackageName,
  subpathOf,
  sharedBundleOf,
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
    expect(sharedBundleOf('react', { build: 'package' }, 'browser')).toBe('react-13d95522');
    expect(sharedBundleOf('Vendor', { build: 'pool', pool: 'Vendor' }, 'browser')).toBe(
      'vendor-ffcd0001'
    );
    expect(mappingBundleOf('@foo/bar')).toBe('foo_bar-70cc7059');
  });

  // The platform is in the hash, so a browser and a node build keep their cache folders apart.
  it('D74: keeps the platforms apart', () => {
    expect(sharedBundleOf('react', { build: 'package' }, 'node')).toBe('react-fb0ebf56');
    expect(sharedBundleOf('vendor', { build: 'pool', pool: 'vendor' }, 'node')).not.toBe(
      sharedBundleOf('vendor', { build: 'pool', pool: 'vendor' }, 'browser')
    );
  });

  it('D74: keeps a package, a pool and a mapping of one name apart', () => {
    const names = [
      sharedBundleOf('vendor', { build: 'package' }, 'browser'),
      sharedBundleOf('vendor', { build: 'pool', pool: 'vendor' }, 'browser'),
      mappingBundleOf('vendor'),
    ];
    expect(new Set(names).size).toBe(3);
  });

  it('names the bundle of a mapping pool and of every mapping, apart from a library', () => {
    expect(mappingBundleOf('@org/a', { build: 'all' })).toBe(
      mappingBundleOf('@org/b', { build: 'all', pool: 'p' })
    );
    const names = [
      mappingBundleOf('x', { build: 'all' }),
      mappingBundleOf('all'),
      mappingBundleOf('mappings'),
      mappingBundleOf('x', { build: 'pool', pool: 'mappings' }),
      sharedBundleOf('x', { build: 'pool', pool: 'mappings' }, 'browser'),
    ];
    expect(new Set(names).size).toBe(names.length);
  });

  it('names a mapping by itself when it only has a pool label', () => {
    expect(mappingBundleOf('@org/a', { pool: 'p' })).toBe(mappingBundleOf('@org/a'));
  });

  it('keeps names that fold alike apart, case included', () => {
    expect(sharedBundleOf('@foo/bar', { build: 'package' }, 'browser')).not.toBe(
      sharedBundleOf('foo-bar', { build: 'package' }, 'browser')
    );
    expect(sharedBundleOf('Foo', { build: 'package' }, 'browser')).toBe('foo-a85a2f35');
    expect(sharedBundleOf('foo', { build: 'package' }, 'browser')).toBe('foo-8f533a15');
  });

  // Hashed as UTF-8 bytes, so the name is the same whatever the platform's string encoding.
  it('hashes a non-ASCII name by its UTF-8 bytes', () => {
    expect(nameHash('é')).not.toBe(nameHash('e'));
    expect(nameHash('é')).toMatch(/^[0-9a-f]{8}$/);
  });
});
