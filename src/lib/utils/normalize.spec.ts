import { describe, expect, it } from 'vitest';
import { bundleNameOf, nameHash, normalize, normalizePackageName, subpathOf } from './normalize.js';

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

describe('bundleNameOf', () => {
  // Pinned: a bundle name is a cache key, so a changed hash rebuilds every cached bundle.
  it('appends the hash of the exact name to its folded segment', () => {
    expect(nameHash('react')).toBe('58fd635c');
    expect(bundleNameOf('browser', 'react')).toBe('browser-react-58fd635c');
    expect(bundleNameOf('mapping', '@foo/bar')).toBe('mapping-foo_bar-c63fb863');
  });

  it('keeps names that fold alike apart, case included', () => {
    expect(bundleNameOf('browser', '@foo/bar')).not.toBe(bundleNameOf('browser', 'foo-bar'));
    expect(bundleNameOf('browser', 'Foo')).toBe('browser-foo-0c7e1677');
    expect(bundleNameOf('browser', 'foo')).toBe('browser-foo-a9f37ed7');
  });

  // Hashed as UTF-8 bytes, so the name is the same whatever the platform's string encoding.
  it('hashes a non-ASCII name by its UTF-8 bytes', () => {
    expect(nameHash('é')).not.toBe(nameHash('e'));
    expect(nameHash('é')).toMatch(/^[0-9a-f]{8}$/);
  });
});
