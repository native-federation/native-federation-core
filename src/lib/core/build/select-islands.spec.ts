import { describe, expect, it } from 'vitest';
import type {
  BuiltBundle,
  Decisions,
  FederationCache,
  ResettableMappingResolver,
} from '../../domain/core/federation-cache.contract.js';
import { toPosix } from '../../utils/path-patterns.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import {
  canonicalPaths,
  reaskDecisions,
  selectIslands,
  selectionPaths,
  type SelectionPaths,
} from './select-islands.js';

// The pure rules, over a made-up disk: a lowercased posix path stands in for the real, case-folded
// one. bundle-selection.spec.ts runs the same rules through a real build against a full build.

const fold = (file: string) => toPosix(file).toLowerCase();
const record = (inputs: string[], decisions: Decisions = {}): BuiltBundle => ({
  inputs,
  canonicalInputs: inputs.map(fold).sort(),
  files: [],
  decisions,
});

const built: Record<string, BuiltBundle> = {
  a: record(['/ws/libs/a/index.ts', '/ws/libs/a/x.ts', '/ws/package.json']),
  b: record(['/ws/libs/b/index.ts', '/ws/shared/u.ts'], {
    '/ws/libs/b/index.ts': { '/ws/libs/a/foo/index.ts': '@org/a' },
  }),
  c: record(['/ws/libs/c/index.ts', '/ws/shared/u.ts']),
  exposed: record(['/ws/apps/e/home.ts']),
};
const islands = Object.keys(built);

// known: on disk and older than the run; created: new in it; without either, a file is deleted.
// watcher: false classifies a file no island read as created.
type Disk = { known?: readonly string[]; created?: readonly string[]; watcher?: false };

const paths = (disk: Disk = {}): SelectionPaths => {
  const known = new Set(disk.known ?? []);
  const created = new Set(disk.created ?? []);
  return {
    canonicalFile: fold,
    canonicalDir: fold,
    exists: file => known.has(file) || created.has(file),
    ...(disk.watcher !== false && { isNew: (file: string) => created.has(file) }),
    islandsContaining: file =>
      new Set(['a', 'b', 'c'].filter(island => fold(file).startsWith(`/ws/libs/${island}/`))),
  };
};

// Answers every decision with '@org/a' but those whose importer is in `flips`.
const resolver = (flips: readonly string[] = []) =>
  ({
    tableKey: () => '',
    decide: (_: string, importer: string) => (flips.includes(importer) ? null : '@org/a'),
  }) as unknown as ResettableMappingResolver;

const select = (
  modifiedFiles: string[],
  disk?: Disk,
  seeds: { unfinished?: readonly string[]; flips?: readonly string[] } = {}
) => {
  const cache: FederationCache = {
    cachePath: '/cache',
    builtBundles: built,
    mappingTableKey: '',
    unfinished: [...(seeds.unfinished ?? [])],
    pendingFiles: Object.fromEntries(islands.map(island => [island, modifiedFiles])),
  };
  const { selection } = selectIslands(
    cache,
    resolver(seeds.flips),
    islands,
    modifiedFiles,
    paths(disk)
  );
  return selection === 'all' ? selection : [...selection].sort();
};

describe('selectIslands', () => {
  it.each([
    ['an empty modifiedFiles', [], undefined, {}, []],
    ['a direct hit', ['/ws/libs/a/x.ts'], { known: ['/ws/libs/a/x.ts'] }, {}, ['a']],
    [
      'a file two islands read',
      ['/ws/shared/u.ts'],
      { known: ['/ws/shared/u.ts'] },
      {},
      ['b', 'c'],
    ],
    [
      'a direct hit in Windows spelling',
      ['\\ws\\libs\\c\\index.ts'],
      { known: ['\\ws\\libs\\c\\index.ts'] },
      {},
      ['c'],
    ],
    // A case-insensitive disk: the watcher knows the file, so it is an edit, not a create.
    [
      'an edit in another case',
      ['/ws/libs/C/Index.ts'],
      { known: ['/ws/libs/C/Index.ts'] },
      {},
      ['c'],
    ],
    [
      'an edited file no island read',
      ['/ws/libs/a/notes.md'],
      { known: ['/ws/libs/a/notes.md'] },
      {},
      [],
    ],
    [
      'unfinished islands',
      ['/ws/README.md'],
      { known: ['/ws/README.md'] },
      { unfinished: ['c'] },
      ['c'],
    ],
    [
      'flipped islands',
      ['/ws/libs/c/index.ts'],
      { known: ['/ws/libs/c/index.ts'] },
      { flips: ['/ws/libs/b/index.ts'] },
      ['b', 'c'],
    ],
    ['an empty modifiedFiles, unfinished', [], undefined, { unfinished: ['c'] }, ['c']],
    ['an empty modifiedFiles, flipped', [], undefined, { flips: ['/ws/libs/b/index.ts'] }, ['b']],
    [
      'an island the plan no longer has',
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
      'a file created that an island already read',
      ['/ws/libs/c/index.ts'],
      { created: ['/ws/libs/c/index.ts'] },
      {},
      ['c'],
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
    [
      'without a watcher, an edit no island read counts as created',
      ['/ws/shared/notes.md'],
      { known: ['/ws/shared/notes.md'], watcher: false },
      {},
      ['b', 'c'],
    ],
    [
      'without a watcher, an edit an island read stays an edit',
      ['/ws/shared/u.ts'],
      { known: ['/ws/shared/u.ts'], watcher: false },
      {},
      ['b', 'c'],
    ],
    ['a deleted file nothing read', ['/ws/docs/old.md'], {}, {}, []],
    ['a deleted folder holding inputs', ['/ws/libs/a'], {}, {}, ['a']],
    ['a deleted folder in another case', ['/ws/Shared'], {}, {}, ['b', 'c']],
  ] as const)('%s', (_, modifiedFiles, disk, seeds, expected) => {
    expect(select([...modifiedFiles], disk, seeds)).toEqual(expected);
  });

  // libs/ab starts with libs/a but is not under it.
  it('a deleted folder does not reach a sibling that shares its prefix', () => {
    const cache: FederationCache = {
      cachePath: '/cache',
      builtBundles: { ab: record(['/ws/libs/ab/x.ts']) },
      mappingTableKey: '',
      pendingFiles: { ab: ['/ws/libs/a'] },
    };

    const { selection } = selectIslands(cache, resolver(), ['ab'], ['/ws/libs/a'], paths());

    expect([...(selection as ReadonlySet<string>)]).toEqual([]);
  });

  it('selects each island against its own pending files', () => {
    const cache: FederationCache = {
      cachePath: '/cache',
      builtBundles: built,
      mappingTableKey: '',
      pendingFiles: { a: ['/ws/libs/a/x.ts'], b: [], c: ['/ws/shared/u.ts'], exposed: [] },
    };
    const disk = { known: ['/ws/libs/a/x.ts', '/ws/shared/u.ts'] };

    const { selection } = selectIslands(cache, resolver(), islands, ['/ws/x'], paths(disk));

    expect([...(selection as ReadonlySet<string>)].sort()).toEqual(['a', 'c']);
  });

  it.each([
    ['a file', ['/ws/libs/a/x.ts']],
    ['nothing', []],
  ])('told %s, builds all when an island has no record or the table changed', (_told, files) => {
    const { exposed: _, ...partial } = built;
    const base = { cachePath: '/cache', mappingTableKey: '', pendingFiles: {} };

    expect(
      selectIslands({ ...base, builtBundles: partial }, resolver(), islands, files, paths())
        .selection
    ).toBe('all');
    expect(
      selectIslands(
        { ...base, builtBundles: built, mappingTableKey: 'old' },
        resolver(),
        islands,
        files,
        paths()
      ).selection
    ).toBe('all');
  });
});

// The real spelling over a disk that ignores case, as macOS and Windows do.
describe('selectionPaths', () => {
  const io = createMemoryIo({ caseInsensitive: true })
    .setFile('/ws/libs/a/index.ts', '')
    .setFile('/ws/libs/a.ts', '');
  const real = selectionPaths(io, canonicalPaths(io), [
    { bundleName: 'a', entryPoints: [{ fileName: '/ws/libs/a/index.ts' }] },
  ]);
  const cache = (): FederationCache => ({
    cachePath: '/cache',
    mappingTableKey: '',
    builtBundles: {
      a: {
        inputs: [],
        canonicalInputs: [real.canonicalFile('/ws/libs/a.ts')],
        files: [],
        decisions: {},
      },
    },
    pendingFiles: { a: ['/WS/Libs/A.ts'] },
  });

  it('spells a file the same in any case', () => {
    expect(real.canonicalFile('/WS/Libs/A.ts')).toBe(real.canonicalFile('/ws/libs/a.ts'));
    expect([...real.islandsContaining('/WS/LIBS/A/new.ts')]).toEqual(['a']);
  });

  it('selects the island that read a file reported in another case', () => {
    const { selection } = selectIslands(cache(), undefined, ['a'], ['/WS/Libs/A.ts'], {
      ...real,
      isNew: () => false,
    });

    expect(selection).toEqual(new Set(['a']));
  });
});

describe('reaskDecisions', () => {
  // b's one decision rewrote foo/index.ts to @org/a; the resolver now inlines it.
  it('returns the importers whose answer changed, by island, and leaves the records alone', () => {
    const before = structuredClone(built);

    expect(reaskDecisions(built, resolver(['/ws/libs/b/index.ts']), islands)).toEqual(
      new Map([['b', ['/ws/libs/b/index.ts']]])
    );
    expect(built).toEqual(before);
  });

  it('returns nothing when every answer holds', () => {
    expect(reaskDecisions(built, resolver(), islands)).toEqual(new Map());
  });

  it('asks quietly', () => {
    const asked: unknown[][] = [];
    const quiet = { decide: (...args: unknown[]) => asked.push(args) && '@org/a' };

    reaskDecisions(built, quiet as unknown as ResettableMappingResolver, islands);

    expect(asked).toEqual([['/ws/libs/a/foo/index.ts', '/ws/libs/b/index.ts', true]]);
  });
});
