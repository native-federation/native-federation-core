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
// models the same way share one case, named after both ids. Every save still rebuilds every
// bundle: each row expects 'all' until selection lands.
//
// The oracle: after each save, the parsed remoteEntry.json and the bytes of every listed file equal
// a fresh init and full build into another outdir and cache. Rows marked † change what init read,
// so they compare against a rebuild of every bundle on the same cache instead.

interface Step extends Save {
  rebuilt: 'all';
  oracle?: 'full' | 'rebuildAll';
  // The files that differ from the oracle's, a Limit the row names.
  stale?: string[];
  // A Limit row whose bundles read other files than a full build's.
  inputsDiffer?: boolean;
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
const all = (files: Save['files'], extra: Partial<Step> = {}): Step => ({
  files,
  rebuilt: 'all',
  ...extra,
});

const ROWS: Row[] = [
  {
    id: '1, 10',
    change: "edit A's internal file, API unchanged; B imports @org/a lazily",
    steps: [all({ 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` })],
  },
  {
    id: '2, 12',
    change: "A's barrel drops the x B rewrote, and w.ts (inlined by B and C) deep-imports",
    steps: [all({ 'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, '') })],
  },
  {
    id: '3',
    change: "A's barrel adds the y C inlined",
    steps: [all({ 'libs/a/index.ts': `${barrel}export { y } from './y';\n` })],
  },
  {
    id: '4',
    change: "export type -> a value export in A's barrel",
    steps: [all({ 'libs/a/index.ts': barrel.replace('export type { tv }', 'export { tv }') })],
  },
  {
    id: '5',
    change: 'N adds an s that clashes with star.ts under export *',
    steps: [all({ 'libs/n/index.ts': `export const n = 'n';\nexport const s = 'ns';\n` })],
  },
  {
    id: '6',
    change: 't.ts, a re-export B deep-imports, gets its own z',
    steps: [all({ 'libs/a/t.ts': `export const z = 'own';\n` })],
  },
  {
    id: '7',
    change: 'an unrelated other.ts pulls a new re.ts into the program',
    steps: [
      all({
        'libs/a/re.ts': `export const re = 're';\n`,
        'libs/a/other.ts': `import './re';\nexport const other = 'other';\n`,
      }),
    ],
  },
  {
    id: '8',
    change: 'edit the y C inlined',
    steps: [all({ 'libs/a/y.ts': `export const y = 'y, edited';\n` })],
  },
  {
    id: '9',
    change: 'edit u.ts, inlined by B and C',
    steps: [all({ 'shared/u.ts': `export const u = 'u, edited';\n` })],
  },
  {
    id: '11',
    change: "nested: sub's barrel adds the t A's x inlined",
    steps: [all({ 'libs/a/sub/index.ts': `export const st = 'st';\nexport { t } from './t';\n` })],
  },
  {
    id: '13',
    change: "delete bar.ts, B's rewrite target, so bar/index.ts takes its place",
    steps: [all({ 'libs/a/bar.ts': null })],
  },
  {
    id: '15 †',
    change: 'create libs/f/src.ts beside the folder key libs/f/src',
    steps: [all({ 'libs/f/src.ts': `export const f = 'file';\n` }, { oracle: 'rebuildAll' })],
  },
  {
    id: '16',
    change: 'create foo.ts beside the foo/index.ts B rewrote onto',
    steps: [all({ 'libs/a/foo.ts': `export const foo = 'shadow';\n` })],
  },
  {
    id: '17',
    change: 'create q.ts shadowing the q/index.ts A and C read',
    steps: [all({ 'shared/q.ts': `export const q = 'shadow';\n` })],
  },
  {
    id: '18',
    change: 'create legacy.ts beside the legacy.js C read',
    steps: [all({ 'libs/c/legacy.ts': `export const legacy = 'ts';\n` })],
  },
  {
    id: '18, two levels up',
    change: 'create shared/deep/v.ts shadowing the v/index.ts C read',
    steps: [all({ 'shared/deep/v.ts': `export const v = 'shadow';\n` })],
  },
  {
    id: '19',
    change: "the first file in A's empty glob folder",
    steps: [all({ 'libs/a/pages/one.ts': `export const one = 1;\n` })],
  },
  {
    id: '19, new subfolder',
    change: "a glob match in a new subfolder of A's",
    steps: [all({ 'libs/a/parts/p1/index.ts': `export const p1 = 1;\n` })],
  },
  {
    id: '20, edit',
    change: 'edit the root README.md',
    steps: [all({ 'README.md': '# ws, edited\n' })],
  },
  {
    id: '20, create',
    change: 'create a root NOTES.md',
    steps: [all({ 'NOTES.md': '# notes\n' })],
  },
  {
    id: '21, doc',
    change: 'edit a doc, then create one',
    steps: [all({ 'docs/guide.md': '# guide, edited\n' }), all({ 'docs/new.md': '# new\n' })],
  },
  {
    id: "21, another app's file",
    change: "edit another app's file, then create one",
    steps: [
      all({ 'apps/other/main.ts': `export const other = 2;\n` }),
      all({ 'apps/other/new.ts': `export const fresh = 1;\n` }),
    ],
  },
  {
    id: '21, spec',
    change: "edit a spec beside A's file, then create one",
    steps: [
      all({ 'libs/a/x.spec.ts': `import { x } from './x';\nx;\n` }),
      all({ 'libs/a/y.spec.ts': `import { y } from './y';\n` }),
    ],
  },
  {
    id: '22, unread file',
    change: 'delete an unread file',
    steps: [all({ 'docs/old.md': null })],
  },
  {
    id: '22, folder',
    change: "delete a folder holding A's inputs, as one event",
    steps: [all({ 'libs/a/widgets': null })],
  },
  {
    id: '23',
    change: "edit the exposed app's own file",
    steps: [all({ 'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}export const more = 1;\n` })],
  },
  {
    id: '24',
    change: 'edit a library only',
    steps: [all({ 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` })],
  },
  {
    id: '25',
    change: 'edit tsconfig.base.json, listed in inputs',
    adapter: { readsConfig: { file: 'tsconfig.base.json', listed: true } },
    steps: [all({ 'tsconfig.base.json': '{}\n' })],
  },
  {
    id: '26 †',
    change: 'edit a tsconfig the adapter does not list',
    adapter: { readsConfig: { file: 'tsconfig.app.json', listed: false } },
    steps: [all({ 'tsconfig.app.json': '{}\n' }, { oracle: 'rebuildAll' })],
  },
  {
    id: '27',
    change: "edit the imports of libs/util's package.json",
    steps: [
      all({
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
    steps: [all({})],
  },
  {
    id: '32, symlink',
    change: "edit B's file, reported through a symlinked folder",
    prepare: root => fs.symlinkSync(path.join(root, 'libs/b'), path.join(root, 'linked-b'), 'dir'),
    steps: [
      all(
        { 'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}export const more = 1;\n` },
        { modified: ['linked-b/index.ts'] }
      ),
    ],
  },
  {
    id: '33',
    change: "B adds a deep import of A's inner, then A's barrel drops it",
    steps: [
      all({
        'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}import { inner } from '../a/internal';\nexport const bi = inner;\n`,
      }),
      all({ 'libs/a/index.ts': barrel.replace(`export { inner } from './internal';\n`, '') }),
    ],
  },
  {
    // A bundler that caches resolutions keeps B's old rewrite of x: B's file is not in its
    // modifiedFiles, and nothing puts it there until a flip does.
    id: '34',
    change: "a bundler that caches resolutions; A's barrel drops x",
    adapter: { cachesResolutions: true },
    steps: [
      all(
        { 'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, '') },
        { stale: ['_org_b.js', '_org_c.js', 'remoteEntry.json'], inputsDiffer: true }
      ),
    ],
  },
  {
    // A const enum B reads from A at compile time is the same case to the graph adapter.
    id: '35, 36',
    change: "edit A's template, which B embeds at compile time",
    steps: [all({ 'libs/a/template.html': '<p>a, edited</p>\n' })],
  },
  {
    id: '37',
    change: "a save that reads nothing, then A's barrel drops x",
    steps: [
      all({ 'README.md': '# ws, edited\n' }),
      all({ 'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, '') }),
    ],
  },
  {
    id: 'chunk',
    change: 'E splits a lazy chunk off, then a library-only edit',
    steps: [
      all({
        'apps/e/lazy.ts': `export const late = 'late';\n`,
        'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}export const late = () => import('./lazy');\n`,
      }),
      all({ 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` }),
    ],
  },
  {
    id: 'production',
    change: "hashed entry names: edit A's internal file, then a library only",
    dev: false,
    steps: [
      all({ 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` }),
      all({ 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` }),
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
      expect(rebuilt.sort()).toEqual(ALL);
      await expectOracle(island, step);
    }
  });

  it.todo('18: a Sass partial created beside the one a bundle read');
  it.todo('32: a case-only folder rename keeps the old spelling (needs a case-insensitive disk)');
});

describe('bundle selection: what each bundle is told changed', () => {
  afterEach(() => vi.restoreAllMocks());

  it("14: deleting A's barrel fails the run, restoring it rebuilds all", async () => {
    const island = await createIsland();

    await expect(island.save({ files: { 'libs/a/index.ts': null } })).rejects.toThrow(
      /Cannot resolve/
    );
    const { rebuilt } = await island.save({ files: { 'libs/a/index.ts': barrel } });

    expect(rebuilt.sort()).toEqual(ALL);
    await island.expectMatchesFullBuild();
  });

  it('28, 29: every bundle gets the files of its own save', async () => {
    const island = await createIsland();

    const models = await island.save({
      files: { 'libs/b/models.ts': `export interface Model { id: number }\n` },
    });
    const edit = await island.save({
      files: { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` },
    });

    expect(Object.values(models.modifiedFiles)).toEqual(ALL.map(() => ['libs/b/models.ts']));
    expect(Object.values(edit.modifiedFiles)).toEqual(ALL.map(() => ['libs/a/internal.ts']));
    await island.expectMatchesFullBuild();
  });

  it('30: after a bundle throws, it and the bundles after it get the failed files too', async () => {
    const island = await createIsland();
    const order = (await island.save({ files: {} })).rebuilt;
    const failing = order[1]!;

    island.failNext(failing);
    await expect(
      island.save({ files: { 'libs/a/y.ts': `export const y = 'y, failed';\n` } })
    ).rejects.toThrow(`${failing} failed`);
    const next = await island.save({ files: { 'shared/u.ts': `export const u = 'u, next';\n` } });

    expect(next.rebuilt).toEqual(order);
    expect(next.modifiedFiles).toEqual(
      Object.fromEntries(
        order.map((label, i) => [label, i < 1 ? ['shared/u.ts'] : ['libs/a/y.ts', 'shared/u.ts']])
      )
    );
    await island.expectMatchesFullBuild();
  });

  it('30, aborted early: a run aborted before the mapping phase still hands its files on', async () => {
    const island = await createIsland();

    await expect(
      island.save({
        files: { 'libs/a/y.ts': `export const y = 'y, aborted';\n` },
        signal: AbortSignal.abort(),
      })
    ).rejects.toThrow(/Aborted/);
    const next = await island.save({ files: { 'shared/u.ts': `export const u = 'u, next';\n` } });

    expect(Object.values(next.modifiedFiles)).toEqual(
      ALL.map(() => ['libs/a/y.ts', 'shared/u.ts'])
    );
    await island.expectMatchesFullBuild();
  });
});

async function expectOracle(
  island: Island,
  { oracle, stale, inputsDiffer }: Step
): Promise<void> {
  if (oracle === 'rebuildAll') await island.expectMatchesRebuildAll({ stale });
  else await island.expectMatchesFullBuild({ stale, inputsDiffer });
}
