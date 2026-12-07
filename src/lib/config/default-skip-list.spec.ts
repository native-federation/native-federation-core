import { describe, expect, it } from 'vitest';
import { isInSkipList, prepareSkipList } from './default-skip-list.js';
import { MIGRATION_GUIDE } from './migration-guide.js';

describe('prepareSkipList', () => {
  it('collects the names', () => {
    expect(prepareSkipList(['a', 'b']).strings).toEqual(new Set(['a', 'b']));
  });

  it('produces an empty set for an empty skip list', () => {
    expect(prepareSkipList([]).strings.size).toBe(0);
  });

  it.each([[/foo/], [(name: string) => name === 'x']])('throws for %s, naming the guide', entry => {
    const run = () => prepareSkipList(['a', entry as unknown as string]);

    expect(run).toThrow('A RegExp or function in skip was removed in v5.');
    expect(run).toThrow("Use the names to skip: skip: ['name'].");
    expect(run).toThrow(`${MIGRATION_GUIDE}#skip-list`);
  });
});

describe('isInSkipList', () => {
  it('matches exact names', () => {
    const skip = prepareSkipList(['react']);
    expect(isInSkipList('react', skip)).toBe(true);
    expect(isInSkipList('react-dom', skip)).toBe(false);
  });

  it('returns false when nothing matches', () => {
    expect(isInSkipList('anything', prepareSkipList([]))).toBe(false);
  });
});
