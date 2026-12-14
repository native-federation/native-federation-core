import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL,
  FIXTURE,
  createIsland,
  type Island,
  type Save,
} from './__test-helpers__/island-harness.js';
import type { GraphAdapterOptions } from './__test-helpers__/graph-build-adapter.js';

// Which mapping and exposed bundles a watch rebuild builds, against what a fresh full build of the
// same disk writes. Row ids follow the table in the contract/06 plan (§5.1); rows the graph adapter
// models the same way share one case, named after both ids. Each save reaches core's watcher as one
// event per written or deleted path, so an edit to a file no bundle read selects nothing, and a
// created one selects its neighbourhood.
//
// The oracle: after each save, the parsed remoteEntry.json and the bytes of every listed file equal
// a fresh init and full build into another outdir and cache. Rows marked † change what init read,
// so they compare against a rebuild of every bundle on the same cache instead.

interface Step extends Save {
  rebuilt: 'all' | readonly string[];
  // Compare against a rebuild of every bundle instead of a fresh full build (the † rows).
  oracle?: 'rebuildAll';
  // The files that differ from the oracle's, a Limit the row names.
  stale?: string[];
  // A † row that a fresh init would also build differently: the files that differ then.
  staleUntilInit?: string[];
}

interface Row {
  id: string;
  change: string;
  adapter?: Omit<GraphAdapterOptions, 'io'>;
  dev?: false;
  prepare?: (root: string) => void;
  steps: Step[];
}

const barrel = FIXTURE['libs/a/index.ts']!;
const step = (rebuilt: Step['rebuilt'], files: Save['files'], extra: Partial<Step> = {}): Step => ({
  files,
  rebuilt,
  ...extra,
});
// Every bundle with an input or a decision target under libs/a: what a file created there selects.
const NEAR_A = ['A', 'sub', 'B', 'C', 'E'];

const ROWS: Row[] = [
  {
    id: '1, 10',
    change: "edit A's internal file, API unchanged; B imports @org/a lazily",
    steps: [step(['A'], { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` })],
  },
  {
    id: '2, 12',
    change: "A's barrel drops the x B rewrote, and w.ts (inlined by B and C) deep-imports",
    steps: [
      step(['A', 'B', 'C'], {
        'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, ''),
      }),
    ],
  },
  {
    id: '3',
    change: "A's barrel adds the y C inlined",
    steps: [step(['A', 'C'], { 'libs/a/index.ts': `${barrel}export { y } from './y';\n` })],
  },
  {
    id: '4',
    change: "export type -> a value export in A's barrel",
    steps: [
      step(['A', 'C'], {
        'libs/a/index.ts': barrel.replace('export type { tv }', 'export { tv }'),
      }),
    ],
  },
  {
    id: '5',
    change: 'N adds an s that clashes with star.ts under export *',
    steps: [
      step(['N', 'B'], { 'libs/n/index.ts': `export const n = 'n';\nexport const s = 'ns';\n` }),
    ],
  },
  {
    id: '6',
    change: 't.ts, a re-export B deep-imports, gets its own z',
    steps: [step(['B'], { 'libs/a/t.ts': `export const z = 'own';\n` })],
  },
  {
    // B's decision names b/index.ts and t.ts; it flips through x.ts and re.ts. An unread file such
    // as the plan's other.ts is outside the analysis program, so it cannot flip anything.
    id: '7',
    change: "x.ts, which A's barrel reaches, imports re.ts, which augments the t.ts B deep-imports",
    steps: [step(['A', 'B'], { 'libs/a/x.ts': `import './re';\n${FIXTURE['libs/a/x.ts']}` })],
  },
  {
    id: '8',
    change: 'edit the y C inlined',
    steps: [step(['C'], { 'libs/a/y.ts': `export const y = 'y, edited';\n` })],
  },
  {
    id: '9',
    change: 'edit u.ts, inlined by B and C',
    steps: [step(['B', 'C'], { 'shared/u.ts': `export const u = 'u, edited';\n` })],
  },
  {
    id: '11',
    change: "nested: sub's barrel adds the t A's x inlined",
    steps: [
      step(['sub', 'A'], {
        'libs/a/sub/index.ts': `export const st = 'st';\nexport { t } from './t';\n`,
      }),
    ],
  },
  {
    id: '13',
    change: "delete bar.ts, B's rewrite target, so bar/index.ts takes its place",
    steps: [step(['A', 'B'], { 'libs/a/bar.ts': null })],
  },
  {
    // Normalize resolved the folder key to src/index.ts, so the table keeps it until a new init.
    id: '15 †',
    change: 'a file created beside a folder key needs a new init',
    steps: [
      step(
        ['F'],
        { 'libs/f/src.ts': `export const f = 'file';\n` },
        { oracle: 'rebuildAll', staleUntilInit: ['_org_f.js', 'remoteEntry.json'] }
      ),
    ],
  },
  {
    id: '16',
    change: 'create foo.ts beside the foo/index.ts B rewrote onto',
    steps: [step(NEAR_A, { 'libs/a/foo.ts': `export const foo = 'shadow';\n` })],
  },
  {
    id: '17',
    change: 'create q.ts shadowing the q/index.ts A and C read',
    steps: [step(['A', 'B', 'C'], { 'shared/q.ts': `export const q = 'shadow';\n` })],
  },
  {
    id: '18',
    change: 'create legacy.ts beside the legacy.js C read',
    steps: [step(['C'], { 'libs/c/legacy.ts': `export const legacy = 'ts';\n` })],
  },
  {
    id: '18, two levels up',
    change: 'create shared/deep/v.ts shadowing the v/index.ts C read',
    steps: [step(['C'], { 'shared/deep/v.ts': `export const v = 'shadow';\n` })],
  },
  {
    id: '19',
    change: "the first file in A's empty glob folder",
    steps: [step(['A'], { 'libs/a/pages/one.ts': `export const one = 1;\n` })],
  },
  {
    id: '19, new subfolder',
    change: "a glob match in a new subfolder of A's",
    steps: [step(['A'], { 'libs/a/parts/p1/index.ts': `export const p1 = 1;\n` })],
  },
  {
    id: '20, edit',
    change: 'edit the root README.md',
    steps: [step([], { 'README.md': '# ws, edited\n' })],
  },
  {
    id: '20, create',
    change: 'create a root NOTES.md',
    steps: [step('all', { 'NOTES.md': '# notes\n' })],
  },
  {
    id: '21, doc',
    change: 'edit a doc, then create one',
    steps: [
      step([], { 'docs/guide.md': '# guide, edited\n' }),
      step([], { 'docs/new.md': '# new\n' }),
    ],
  },
  {
    id: "21, another app's file",
    change: "edit another app's file, then create one",
    steps: [
      step([], { 'apps/other/main.ts': `export const other = 2;\n` }),
      step([], { 'apps/other/new.ts': `export const fresh = 1;\n` }),
    ],
  },
  {
    id: '21, spec',
    change: "edit a spec beside A's file, then create one",
    steps: [
      step([], { 'libs/a/x.spec.ts': `import { x } from './x';\nx;\n` }),
      step(NEAR_A, { 'libs/a/y.spec.ts': `import { y } from './y';\n` }),
    ],
  },
  {
    id: '22, unread file',
    change: 'delete an unread file',
    steps: [step([], { 'docs/old.md': null })],
  },
  {
    id: '22, folder',
    change: "delete a folder holding A's inputs, as one event",
    steps: [step(['A'], { 'libs/a/widgets': null })],
  },
  {
    id: '23',
    change: "edit the exposed app's own file",
    steps: [
      step(['E'], { 'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}export const more = 1;\n` }),
    ],
  },
  {
    id: '24',
    change: 'edit a library only',
    steps: [
      step(['D'], { 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` }),
    ],
  },
  {
    id: '25',
    change: 'edit tsconfig.base.json, listed in inputs',
    adapter: { readsConfig: { file: 'tsconfig.base.json', listed: true } },
    steps: [step('all', { 'tsconfig.base.json': '{}\n' })],
  },
  {
    id: '26 †',
    change: 'edit a tsconfig the adapter does not list',
    adapter: { readsConfig: { file: 'config/tsconfig.app.json', listed: false } },
    steps: [
      step(
        [],
        { 'config/tsconfig.app.json': '{}\n' },
        {
          oracle: 'rebuildAll',
          stale: [
            'Home.js',
            '_org_a.js',
            '_org_a_sub.js',
            '_org_b.js',
            '_org_c.js',
            '_org_d.js',
            '_org_f.js',
            '_org_n.js',
            '_org_util.js',
            'remoteEntry.json',
          ],
        }
      ),
    ],
  },
  {
    id: '27',
    change: "edit the imports of libs/util's package.json",
    steps: [
      step(['util'], {
        'libs/util/package.json': JSON.stringify({
          name: '@org/util',
          version: '1.0.0',
          imports: { '#impl': './impl-b.ts' },
        }),
      }),
    ],
  },
  {
    id: '31',
    change: 'an empty modifiedFiles',
    steps: [step('all', {})],
  },
  {
    id: '32, symlink',
    change: "edit B's file, reported through a symlinked folder",
    prepare: root => fs.symlinkSync(path.join(root, 'libs/b'), path.join(root, 'linked-b'), 'dir'),
    steps: [
      step(
        ['B'],
        { 'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}export const more = 1;\n` },
        { modified: ['linked-b/index.ts'] }
      ),
    ],
  },
  {
    id: '33',
    change: "B adds a deep import of A's inner, then A's barrel drops it",
    steps: [
      step(['B'], {
        'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}import { inner } from '../a/internal';\nexport const bi = inner;\n`,
      }),
      step(['A', 'B', 'E'], {
        'libs/a/index.ts': barrel.replace(`export { inner } from './internal';\n`, ''),
      }),
    ],
  },
  {
    // B's build was told of its file, so the decision it no longer asks is dropped, not kept.
    id: '33, removed',
    change: "B adds then removes a deep import of A's inner, then A's barrel drops it",
    steps: [
      step(['B'], {
        'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}import { inner } from '../a/internal';\nexport const bi = inner;\n`,
      }),
      step(['B'], { 'libs/b/index.ts': FIXTURE['libs/b/index.ts']! }),
      step(['A', 'E'], {
        'libs/a/index.ts': barrel.replace(`export { inner } from './internal';\n`, ''),
      }),
    ],
  },
  {
    // A bundler that caches resolutions would keep B's old rewrite of x, but the flip puts B's
    // importers in its modifiedFiles.
    id: '34',
    change: "a bundler that caches resolutions; A's barrel drops x",
    adapter: { cachesResolutions: true },
    steps: [
      step(['A', 'B', 'C'], {
        'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, ''),
      }),
    ],
  },
  {
    // Author coupling: B stays stale until it is saved. A const enum B reads from A at compile
    // time is the same case to the graph adapter.
    id: '35, 36',
    change: "edit A's template, which B embeds at compile time",
    // No bundle lists the template, so the edit selects nothing: A never read it either.
    steps: [
      step(
        [],
        { 'libs/a/templates/card.html': '<p>a, edited</p>\n' },
        { stale: ['_org_b.js', 'remoteEntry.json'] }
      ),
    ],
  },
  {
    id: '37',
    change: "a save that reads nothing, then A's barrel drops x",
    steps: [
      step([], { 'docs/guide.md': '# guide, edited\n' }),
      step(['A', 'B', 'C'], {
        'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, ''),
      }),
    ],
  },
  {
    id: 'chunk',
    change: 'E splits a lazy chunk off, then a library-only edit',
    steps: [
      step(['E'], {
        'apps/e/lazy.ts': `export const late = 'late';\n`,
        'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}export const late = () => import('./lazy');\n`,
      }),
      step(['D'], { 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` }),
    ],
  },
  {
    id: 'production',
    change: "hashed entry names: edit A's internal file, then a library only",
    dev: false,
    steps: [
      step(['A'], { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` }),
      step(['D'], { 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` }),
    ],
  },
];

describe('bundle selection: rows against a full build', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(ROWS.map(row => [`${row.id}: ${row.change}`, row] as const))('%s', async (_, row) => {
    const island = await createIsland(row.adapter, { dev: row.dev });
    row.prepare?.(island.root);

    for (const step of row.steps) {
      const { rebuilt } = await island.save(step);
      expect([...rebuilt].sort()).toEqual(step.rebuilt === 'all' ? ALL : [...step.rebuilt].sort());
      await expectOracle(island, step);
    }
  });

  it.todo('18: a Sass partial created beside the one a bundle read');
  it.todo('32: a case-only folder rename keeps the old spelling (needs a case-insensitive disk)');
});

describe('bundle selection: what each bundle is told changed', () => {
  afterEach(() => vi.restoreAllMocks());

  // The deletion changes the mapping table, so the run builds all and fails at A. Its restore
  // gives the table back: A rebuilds directly, and the bundles that run left unfinished with it.
  it("14: deleting A's barrel fails the run, restoring it rebuilds what it left", async () => {
    const island = await createIsland();

    await expect(island.save({ files: { 'libs/a/index.ts': null } })).rejects.toThrow(
      /Cannot resolve/
    );
    // N reads nothing of A's: only the table guard's all-run builds it.
    expect(island.attempted()).toEqual(['N', 'A']);
    const { rebuilt } = await island.save({ files: { 'libs/a/index.ts': barrel } });

    expect(rebuilt.sort()).toEqual(ALL.filter(label => label !== 'N'));
    await island.expectMatchesFullBuild();
  });

  it('28, 29: a skipped bundle gets the files it missed at its next build', async () => {
    const island = await createIsland();

    const models = await island.save({
      files: { 'libs/b/models.ts': `export interface Model { id: number }\n` },
    });
    const edit = await island.save({
      files: { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` },
    });

    expect(models.modifiedFiles).toEqual({});
    expect(edit.modifiedFiles).toEqual({ A: ['libs/b/models.ts', 'libs/a/internal.ts'] });
    await island.expectMatchesFullBuild();
  });

  it('30: the bundle that threw and the ones after it build at the next save', async () => {
    const island = await createIsland();

    island.failNext('C');
    await expect(
      island.save({ files: { 'shared/u.ts': `export const u = 'u, failed';\n` } })
    ).rejects.toThrow('C failed');
    const next = await island.save({
      files: { 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` },
    });

    // B built before C threw; D was never selected but still heard of u.ts.
    expect(next.rebuilt).toEqual(['C', 'D']);
    expect(next.modifiedFiles).toEqual({
      C: ['shared/u.ts', 'libs/d/index.ts'],
      D: ['shared/u.ts', 'libs/d/index.ts'],
    });
    await island.expectMatchesFullBuild();
  });

  it('30, aborted early: a run aborted before selecting still hands its files on', async () => {
    const island = await createIsland();

    await expect(
      island.save({
        files: { 'libs/a/y.ts': `export const y = 'y, aborted';\n` },
        signal: AbortSignal.abort(),
      })
    ).rejects.toThrow(/Aborted/);
    const next = await island.save({
      files: { 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` },
    });

    expect(next.rebuilt.sort()).toEqual(['C', 'D']);
    expect(Object.values(next.modifiedFiles)).toEqual(
      ['C', 'D'].map(() => ['libs/a/y.ts', 'libs/d/index.ts'])
    );
    await island.expectMatchesFullBuild();
  });
});

describe('bundle selection: what the watcher counts as created', () => {
  afterEach(() => vi.restoreAllMocks());

  const spec = 'libs/a/y.spec.ts';

  it('without a watcher, an edit to a file no bundle read counts as created', async () => {
    const island = await createIsland();

    const { rebuilt } = await island.save({
      files: { 'README.md': '# ws, edited\n' },
      watcher: false,
    });

    expect(rebuilt.sort()).toEqual(ALL);
  });

  // The adapter reports the failed run's files again; they still count as created.
  it('a failed run consumes nothing', async () => {
    const island = await createIsland();

    island.failNext('E');
    await expect(island.save({ files: { [spec]: `export const ys = 1;\n` } })).rejects.toThrow(
      'E failed'
    );
    const { rebuilt } = await island.save({ files: {}, modified: [spec] });

    expect(rebuilt.sort()).toEqual([...NEAR_A].sort());
    await island.expectMatchesFullBuild();
  });

  it('a full build after a re-init consumes the creates before it', async () => {
    const island = await createIsland();

    island.change({ [spec]: `export const ys = 1;\n` });
    await island.reinit();
    const full = await island.save({ files: {}, modified: [] });
    const next = await island.save({ files: {}, modified: [spec] });

    expect(full.rebuilt.sort()).toEqual(ALL);
    expect(next.rebuilt).toEqual([]);
    await island.expectMatchesFullBuild();
  });
});

async function expectOracle(
  island: Island,
  { oracle, stale, staleUntilInit }: Step
): Promise<void> {
  if (oracle === 'rebuildAll') await island.expectMatchesRebuildAll({ stale });
  else await island.expectMatchesFullBuild({ stale });
  if (staleUntilInit) await island.expectMatchesFullBuild({ stale: staleUntilInit });
}
