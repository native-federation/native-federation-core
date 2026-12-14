import { describe, expect, it } from 'vitest';
import type {
  BuiltBundle,
  ResettableMappingResolver,
} from '../../domain/core/federation-cache.contract.js';
import { reaskDecisions, selectBundles, type SelectionPaths } from './select-bundles.js';

// The pure rules, over a made-up disk: a lowercased path stands in for the real, case-folded one.
// bundle-selection.spec.ts runs the same rules through a real build against a full build.

const record = (inputs: string[], decisions: Record<string, string | null> = {}): BuiltBundle => ({
  inputs,
  files: [],
  decisions,
});

const built: Record<string, BuiltBundle> = {
  a: record(['/ws/libs/a/index.ts', '/ws/libs/a/x.ts', '/ws/package.json']),
  b: record(['/ws/libs/b/index.ts', '/ws/shared/u.ts'], {
    '/ws/libs/b/index.ts\0/ws/libs/a/foo/index.ts': '@org/a',
  }),
  c: record(['/ws/libs/c/index.ts', '/ws/shared/u.ts']),
  exposed: record(['/ws/apps/e/home.ts']),
};
const bundles = Object.keys(built);

type Disk = { known?: readonly string[]; created?: readonly string[] };

const paths = (disk: Disk = {}): SelectionPaths => {
  const known = new Set(disk.known ?? []);
  const created = new Set(disk.created ?? []);
  return {
    canonicalFile: file => file.toLowerCase(),
    canonicalDir: dir => dir.toLowerCase(),
    exists: file => known.has(file) || created.has(file),
    isNew: file => created.has(file),
    mappingsContaining: file =>
      ['a', 'b', 'c'].filter(bundle => file.toLowerCase().startsWith(`/ws/libs/${bundle}/`)),
  };
};

const select = (
  modifiedFiles: string[],
  disk?: Disk,
  seeds: { unfinished?: readonly string[]; flipped?: readonly string[] } = {}
) => {
  const selection = selectBundles(
    bundles,
    built,
    seeds.unfinished ?? [],
    new Set(seeds.flipped ?? []),
    modifiedFiles,
    paths(disk)
  );
  return selection === 'all' ? selection : [...selection].sort();
};

describe('selectBundles', () => {
  it.each([
    ['an empty modifiedFiles', [], undefined, {}, 'all'],
    ['a direct hit', ['/ws/libs/a/x.ts'], undefined, {}, ['a']],
    ['a file two bundles read', ['/ws/shared/u.ts'], undefined, {}, ['b', 'c']],
    ['a direct hit in Windows spelling', ['\\ws\\libs\\c\\index.ts'], undefined, {}, ['c']],
    [
      'an edited file no bundle read',
      ['/ws/libs/a/notes.md'],
      { known: ['/ws/libs/a/notes.md'] },
      {},
      [],
    ],
    [
      'unfinished bundles',
      ['/ws/README.md'],
      { known: ['/ws/README.md'] },
      { unfinished: ['c'] },
      ['c'],
    ],
    ['flipped bundles', ['/ws/libs/c/index.ts'], undefined, { flipped: ['b'] }, ['b', 'c']],
    [
      'a bundle the plan no longer has',
      ['/ws/README.md'],
      { known: ['/ws/README.md'] },
      { unfinished: ['gone'] },
      [],
    ],
    [
      'a file created beside inputs',
      ['/ws/shared/u.js'],
      { created: ['/ws/shared/u.js'] },
      {},
      ['b', 'c'],
    ],
    [
      'a file created beside a decision target',
      ['/ws/libs/a/foo/extra.ts'],
      { created: ['/ws/libs/a/foo/extra.ts'] },
      {},
      ['a', 'b'],
    ],
    [
      'a file created where nothing was read, inside a mapping',
      ['/ws/libs/c/pages/one.ts'],
      { created: ['/ws/libs/c/pages/one.ts'] },
      {},
      ['c'],
    ],
    [
      'a file created at the root',
      ['/ws/NOTES.md'],
      { created: ['/ws/NOTES.md'] },
      {},
      ['a', 'b', 'c', 'exposed'],
    ],
    ['a deleted file nothing read', ['/ws/docs/old.md'], {}, {}, []],
    ['a deleted folder holding inputs', ['/ws/libs/a'], {}, {}, ['a']],
    ['a deleted folder in another case', ['/ws/Shared'], {}, {}, ['b', 'c']],
  ] as const)('%s', (_, modifiedFiles, disk, seeds, expected) => {
    expect(select([...modifiedFiles], disk, seeds)).toEqual(expected);
  });

  it('rebuilds all when a bundle has no record', () => {
    const { exposed: _, ...partial } = built;
    expect(selectBundles(bundles, partial, [], new Set(), ['/ws/libs/a/x.ts'], paths())).toBe(
      'all'
    );
  });
});

describe('reaskDecisions', () => {
  // b's one decision rewrote foo/index.ts to @org/a; the resolver now inlines it.
  it('returns the importers whose answer changed, by bundle, and leaves the records alone', () => {
    const resolver = { decide: () => null } as unknown as ResettableMappingResolver;
    const before = structuredClone(built);

    expect(reaskDecisions(built, resolver, bundles)).toEqual(
      new Map([['b', ['/ws/libs/b/index.ts']]])
    );
    expect(built).toEqual(before);
  });

  it('returns nothing when every answer holds', () => {
    const resolver = { decide: () => '@org/a' } as unknown as ResettableMappingResolver;

    expect(reaskDecisions(built, resolver, bundles)).toEqual(new Map());
  });
});
