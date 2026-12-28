import * as fs from 'fs';
import * as path from 'path';
import { setTimeout as sleep } from 'timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL,
  FIXTURE,
  createWorkspace,
  type Workspace,
  type Save,
} from './__test-helpers__/workspace-harness.js';
import type { GraphAdapterOptions } from './__test-helpers__/graph-build-adapter.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { standInAnalyzer } from '../config/__test-helpers__/stand-in-analyzer.js';

// Which mapping and exposed bundles a watch rebuild builds, against what a fresh full build of the
// same disk writes. workspace-harness.ts cites rows by id; a row with two ids stands for two cases
// the graph adapter models the same way. Each save reaches core's watcher as one event per written
// or deleted path, so an edit to a file no bundle read selects nothing, and a created one selects
// its neighbourhood.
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
  // `stale`, when the bundler caches sources and resolutions.
  staleWhenCaching?: string[];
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
const step = (rebuilt: Step['rebuilt'], files: Save['files'], extra: Partial<Step> = {}): Step => ({
  files,
  rebuilt,
  ...extra,
});
// Every bundle with an input or a decision target under libs/a: what a file created there selects.
const NEAR_A = ['A', 'sub', 'B', 'C', 'E'];

// B and C without shared/w.ts, which deep-imports A's x.
const B_AWAY = `export const b = 'b';\n`;
const B_BACK = `import { w } from '../../shared/w';\nexport const b = w;\n`;
const C_AWAY = `export { q as c } from '../../shared/q';\n`;
const NO_X = barrel.replace(`export { x } from './x';\n`, '');
const NO_WATCHER = { watcher: false } as const;

const STALE_FLIP = ['_org_b.js', '_org_c.js', 'remoteEntry.json'];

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
        {
          oracle: 'rebuildAll',
          staleUntilInit: ['_org_f.js', 'remoteEntry.json'],
          inputsDiffer: true,
        }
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
    id: '19, exposed',
    change: 'the first file in a new folder the exposed app globs',
    steps: [
      step(['E'], {
        'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}export const routes = import.meta.glob('./routes/*.ts');\n`,
      }),
      step(['E'], { 'apps/e/routes/r1.ts': `export const r1 = 1;\n` }),
    ],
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
    // Nothing names B's file, so only a full build finds the edit.
    id: '31',
    change: "edit A's internal file, then B's file without modifiedFiles",
    steps: [
      step(['A'], { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` }),
      step(
        'all',
        { 'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}export const more = 1;\n` },
        { modified: 'unknown' }
      ),
    ],
  },
  {
    // Limit: core tells a bundle the spelling the watcher reported, so a bundler that caches by
    // the spelling it read keeps the old text.
    id: '32, symlink',
    change: "edit B's file twice through a symlinked folder: a create, then an edit",
    prepare: root => fs.symlinkSync(path.join(root, 'libs/b'), path.join(root, 'linked-b'), 'dir'),
    steps: [1, 2].map(more =>
      step(
        ['B'],
        { 'linked-b/index.ts': `${FIXTURE['libs/b/index.ts']}export const more = ${more};\n` },
        { staleWhenCaching: ['_org_b.js', 'remoteEntry.json'] }
      )
    ),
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
    // extra.ts leaves B's inputs, so its decision goes with it, though no build asked about it.
    id: '33, unread importer',
    change: "B inlines a file deep-importing A's inner, then stops; A's barrel drops inner",
    steps: [
      step(['B'], {
        'libs/b/extra.ts': `import { inner } from '../a/internal';\nexport const e = inner;\n`,
        'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}import { e } from './extra';\nexport const be = e;\n`,
      }),
      step(['B'], { 'libs/b/index.ts': FIXTURE['libs/b/index.ts']! }),
      step(['A', 'E'], {
        'libs/a/index.ts': barrel.replace(`export { inner } from './internal';\n`, ''),
      }),
    ],
  },
  {
    // extra.ts asks the resolver nothing once it imports nothing, but its build was told it was
    // edited, so its old decision goes: the barrel's change does not reach B, now or later.
    id: '33, importer imports nothing',
    change:
      "B inlines a file deep-importing A's inner, which then drops the import; A's barrel drops inner",
    steps: [
      step(['B'], {
        'libs/b/extra.ts': `import { inner } from '../a/internal';\nexport const e = inner;\n`,
        'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}import { e } from './extra';\nexport const be = e;\n`,
      }),
      step(['B'], { 'libs/b/extra.ts': `export const e = 'inner';\n` }),
      step(['A', 'E'], {
        'libs/a/index.ts': barrel.replace(`export { inner } from './internal';\n`, ''),
      }),
      step([], { 'docs/guide.md': '# guide, edited\n' }),
    ],
  },
  {
    id: '33, importer imports only packages',
    change: 'as above, but extra.ts keeps a bare import of @org/n',
    steps: [
      step(['B'], {
        'libs/b/extra.ts': `import { inner } from '../a/internal';\nexport const e = inner;\n`,
        'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}import { e } from './extra';\nexport const be = e;\n`,
      }),
      step(['B'], { 'libs/b/extra.ts': `import { n } from '@org/n';\nexport const e = n;\n` }),
      step(['A', 'E'], {
        'libs/a/index.ts': barrel.replace(`export { inner } from './internal';\n`, ''),
      }),
      step([], { 'docs/guide.md': '# guide, edited\n' }),
    ],
  },
  {
    // A bundler that caches resolutions would keep B's old rewrite of x, but the flip puts B's
    // importers in its modifiedFiles. B's build after u.ts asks nothing about b/index.ts, so the
    // decision it recorded there must outlive that build for the flip to find it.
    id: '34',
    change: "a bundler that caches resolutions; edit u.ts, then A's barrel drops x",
    adapter: { cachesResolutions: true },
    steps: [
      step(['B', 'C'], { 'shared/u.ts': `export const u = 'u, edited';\n` }),
      step(['A', 'B', 'C'], {
        'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, ''),
      }),
    ],
  },
  {
    // Limit: a bundler that skips the resolver even for a file it is told of keeps its old
    // rewrites, so the answers recorded for B and C stay, and their flip recurs on every save.
    id: '34, never re-asks',
    change: "a bundler that never asks twice; A's barrel drops x, then a doc is edited",
    adapter: { cachesResolutions: 'always' },
    steps: [
      step(
        ['A', 'B', 'C'],
        { 'libs/a/index.ts': barrel.replace(`export { x } from './x';\n`, '') },
        { stale: STALE_FLIP, staleWhenCaching: STALE_FLIP, inputsDiffer: true }
      ),
      step(
        ['B', 'C'],
        { 'docs/guide.md': '# guide, edited\n' },
        { stale: STALE_FLIP, staleWhenCaching: STALE_FLIP, inputsDiffer: true }
      ),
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
    id: 'T46',
    change:
      'a loose file in A imports back into A; the sub barrel starts and stops publishing its target',
    steps: [
      step(['A', 'B', 'C'], {
        'shared/back.ts': `import { t } from '../libs/a/sub/t';\nexport const back = t;\n`,
        'libs/a/index.ts': `import { back } from '../../shared/back';\nexport const ab = back;\nexport { t } from './sub/t';\n${barrel}`,
      }),
      step([], { 'docs/guide.md': '# guide, edited\n' }),
      step(['sub', 'A'], {
        'libs/a/sub/index.ts': `export const st = 'st';\nexport { t } from './t';\n`,
      }),
      step([], { 'docs/guide.md': '# guide, edited twice\n' }),
      step(['sub', 'A'], { 'libs/a/sub/index.ts': `export const st = 'st';\n` }),
    ],
  },
  {
    id: '38',
    change: "B leaves w.ts, A's barrel drops the x it deep-imports, B takes w.ts back",
    steps: [
      step(['B'], { 'libs/b/index.ts': B_AWAY }),
      step(['A', 'C'], { 'libs/a/index.ts': NO_X }),
      step(['B'], { 'libs/b/index.ts': B_BACK }),
    ],
  },
  {
    // B's second build hears of w.ts without reading it.
    id: '38, built in between',
    change: "B leaves w.ts and builds again, A's barrel drops x, B takes w.ts back",
    steps: [
      step(['B'], { 'libs/b/index.ts': B_AWAY }),
      step(['B'], { 'libs/b/index.ts': `${B_AWAY}// edited\n` }),
      step(['A', 'C'], { 'libs/a/index.ts': NO_X }),
      step(['B'], { 'libs/b/index.ts': B_BACK }),
    ],
  },
  {
    id: '38, back before the answer changes',
    change: "B leaves w.ts and takes it back, then A's barrel drops x",
    steps: [
      step(['B'], { 'libs/b/index.ts': B_AWAY }),
      step(['B'], { 'libs/b/index.ts': B_BACK }),
      step(['A', 'B', 'C'], { 'libs/a/index.ts': NO_X }),
    ],
  },
  {
    // Without a watcher a file nothing reads counts as created, so a pending w.ts would select B
    // and C at every save.
    id: '38, unrelated saves',
    change: "without a watcher: B and C leave w.ts, A's barrel drops x, a doc is saved twice",
    steps: [
      step(['B', 'C'], { 'libs/b/index.ts': B_AWAY, 'libs/c/index.ts': C_AWAY }, NO_WATCHER),
      step(['A'], { 'libs/a/index.ts': NO_X }, NO_WATCHER),
      step([], { 'docs/guide.md': '# guide, edited\n' }, NO_WATCHER),
      step([], { 'docs/guide.md': '# guide, edited again\n' }, NO_WATCHER),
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

// A bundler that keeps what it read and resolved of every file it is not told changed.
const CACHING = { cachesSources: true, cachesResolutions: true } as const;
const B_OTHER = `import { other } from '../a/other';\n${FIXTURE['libs/b/index.ts']}`;

describe.each([
  ['rows against a full build', {}],
  ['rows against a full build, with a caching bundler', CACHING],
] as const)('bundle selection: %s', (_, bundler) => {
  afterEach(() => vi.restoreAllMocks());

  it.each(ROWS.map(row => [`${row.id}: ${row.change}`, row] as const))('%s', async (_, row) => {
    const ws = await createWorkspace({ ...bundler, ...row.adapter }, { dev: row.dev });
    row.prepare?.(ws.root);

    for (const step of row.steps) {
      const { rebuilt } = await ws.save(step);
      expect([...rebuilt].sort()).toEqual(step.rebuilt === 'all' ? ALL : [...step.rebuilt].sort());
      const stale = (bundler === CACHING && step.staleWhenCaching) || step.stale;
      await expectOracle(ws, { ...step, stale });
    }
  });

  it.todo('18: a Sass partial created beside the one a bundle read');
  it.todo('32: a case-only folder rename keeps the old spelling (needs a case-insensitive disk)');
});

describe('bundle selection: what each bundle is told changed', () => {
  afterEach(() => vi.restoreAllMocks());

  // The deletion changes the mapping table, so the run builds all and fails at A, after N built
  // against the table without A. The restore changes the table back, so it builds all again.
  it("14: deleting A's barrel fails the run, restoring it rebuilds all", async () => {
    const ws = await createWorkspace();

    await expect(ws.save({ files: { 'libs/a/index.ts': null } })).rejects.toThrow(/Cannot resolve/);
    // N reads nothing of A's: only the table guard's all-run builds it.
    expect(ws.attempted()).toEqual(['N', 'A']);
    const { rebuilt } = await ws.save({ files: { 'libs/a/index.ts': barrel } });

    expect(rebuilt.sort()).toEqual(ALL);
    await ws.expectMatchesFullBuild();
  });

  it("core's own files add nothing to the pending lists and select nothing", async () => {
    const ws = await createWorkspace();
    const [cacheFolder] = fs.readdirSync(path.join(ws.root, '.cache'));
    fs.symlinkSync(path.join(ws.root, 'dist'), path.join(ws.root, 'linked-dist'), 'dir');

    const own = await ws.save({
      files: {},
      modified: [
        'dist/remoteEntry.json',
        'dist/importmap.json',
        'dist/nf-graph.json',
        'dist/_org_a.js',
        // The same files, spelled as selection spells them.
        'DIST/_org_b.js',
        'linked-dist/_org_c.js',
        `.cache/${cacheFolder}/any.json`,
      ],
    });
    const next = await ws.save({
      files: { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` },
    });

    expect(own.rebuilt).toEqual([]);
    expect(next.modifiedFiles).toEqual({ A: ['libs/a/internal.ts'] });
  });

  // The graph adapter names a chunk after its source; core renames it after its bytes and removes
  // the bundler's name, whose delete a watcher reports at the next save.
  it("the bundler's names core renamed away select nothing at the next save", async () => {
    const ws = await createWorkspace();
    await ws.save({
      files: {
        'apps/e/lazy.ts': `export const late = 'late';\n`,
        'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}export const late = () => import('./lazy');\n`,
      },
    });

    const deletes = await ws.save({
      files: {},
      modified: ['dist/chunk-lazy.js', 'dist/chunk-lazy.js.map'],
    });
    const next = await ws.save({
      files: { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` },
    });

    expect(fs.existsSync(path.join(ws.root, 'dist/chunk-lazy.js'))).toBe(false);
    expect(deletes.rebuilt).toEqual([]);
    expect(next.modifiedFiles).toEqual({
      A: ['apps/e/lazy.ts', 'apps/e/home.ts', 'libs/a/internal.ts'],
    });
  });

  // The deletes may arrive a run late, so the names stay core's own for two runs, and no longer.
  it("the bundler's names core renamed away stay its own for two runs", async () => {
    const ws = await createWorkspace();
    const edit = (text: string) => ({
      files: { 'libs/a/internal.ts': `export const inner = '${text}';\n` },
    });
    const deletes = { files: {}, modified: ['dist/chunk-lazy.js', 'dist/chunk-lazy.js.map'] };
    await ws.save({
      files: {
        'apps/e/lazy.ts': `export const late = 'late';\n`,
        'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}export const late = () => import('./lazy');\n`,
      },
    });
    await ws.save(edit('inner, edited'));

    const late = await ws.save(deletes);
    const afterLate = await ws.save(edit('inner, edited again'));
    await ws.save(deletes);
    const afterWindow = await ws.save(edit('inner, edited once more'));

    expect(late.rebuilt).toEqual([]);
    expect(afterLate.modifiedFiles).toEqual({ A: ['libs/a/internal.ts'] });
    expect(afterWindow.modifiedFiles).toEqual({ A: [...deletes.modified, 'libs/a/internal.ts'] });
  });

  // Exact paths, not the whole outdir: some workspaces keep sources inside it.
  it('a source under the outdir still selects its island', async () => {
    const ws = await createWorkspace();
    await ws.save({
      files: {
        'dist/src/extra.ts': `export const e = 'e';\n`,
        'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}import { e } from '../../dist/src/extra';\nexport const be = e;\n`,
      },
    });

    const { rebuilt } = await ws.save({
      files: { 'dist/src/extra.ts': `export const e = 'e, edited';\n` },
    });

    expect(rebuilt).toEqual(['B']);
    await ws.expectMatchesFullBuild();
  });

  it('28, 29: a skipped bundle gets the files it missed at its next build', async () => {
    const ws = await createWorkspace();

    const models = await ws.save({
      files: { 'libs/b/models.ts': `export interface Model { id: number }\n` },
    });
    const edit = await ws.save({
      files: { 'libs/a/internal.ts': `export const inner = 'inner, edited';\n` },
    });

    expect(models.modifiedFiles).toEqual({});
    expect(edit.modifiedFiles).toEqual({ A: ['libs/b/models.ts', 'libs/a/internal.ts'] });
    await ws.expectMatchesFullBuild();
  });

  it('30: the bundle that threw and the ones after it build at the next save', async () => {
    const ws = await createWorkspace();

    ws.failNext('C');
    await expect(
      ws.save({ files: { 'shared/u.ts': `export const u = 'u, failed';\n` } })
    ).rejects.toThrow('C failed');
    const next = await ws.save({
      files: { 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` },
    });

    // B built before C threw; D was never selected but still heard of u.ts.
    expect(next.rebuilt).toEqual(['C', 'D']);
    expect(next.modifiedFiles).toEqual({
      C: ['shared/u.ts', 'libs/d/index.ts'],
      D: ['shared/u.ts', 'libs/d/index.ts'],
    });
    await ws.expectMatchesFullBuild();
  });

  it('30, aborted early: a run aborted before selecting still hands its files on', async () => {
    const ws = await createWorkspace();

    await expect(
      ws.save({
        files: { 'libs/a/y.ts': `export const y = 'y, aborted';\n` },
        signal: AbortSignal.abort(),
      })
    ).rejects.toThrow(/Aborted/);
    const next = await ws.save({
      files: { 'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = [x];\n` },
    });

    expect(next.rebuilt.sort()).toEqual(['C', 'D']);
    expect(Object.values(next.modifiedFiles)).toEqual(
      ['C', 'D'].map(() => ['libs/a/y.ts', 'libs/d/index.ts'])
    );
    await ws.expectMatchesFullBuild();
  });

  // A bundler keeps what it resolved in a build that failed, and does not ask again.
  it.each([
    ['fails to resolve an import', true],
    ['is aborted after the bundle built', false],
  ])(
    'a build that asked about w.ts and %s still rebuilds D when the answer changes',
    async (_, fails) => {
      const ws = await createWorkspace(CACHING);
      const d = `import { w } from '../../shared/w';\nexport const d = w;\n`;
      const aborted = new AbortController();
      if (!fails) ws.beforeNext('D', () => aborted.abort());
      await expect(
        ws.save({
          files: { 'libs/d/index.ts': fails ? `${d}import './typo';\n` : d },
          signal: aborted.signal,
        })
      ).rejects.toThrow(fails ? /Cannot resolve/ : /Aborted after bundle/);

      const retry = await ws.save({ files: { 'libs/d/index.ts': d } });
      const flip = await ws.save({ files: { 'libs/a/index.ts': NO_X } });

      expect(retry.modifiedFiles).toEqual({ D: ['libs/d/index.ts', 'shared/w.ts'] });
      expect(flip.rebuilt.sort()).toEqual(['A', 'B', 'C', 'D']);
      await ws.expectMatchesFullBuild();
    }
  );

  // The adapter asks about every relative import in the bundle; B's other files are unchanged.
  it('a failed build adds no file whose answers core still has', async () => {
    const ws = await createWorkspace();
    const b = `${FIXTURE['libs/b/index.ts']}export * from './models';\n`;
    await ws.save({
      files: {
        'libs/b/index.ts': b,
        'libs/b/models.ts': `export * from './more';\n`,
        'libs/b/more.ts': `export const more = 1;\n`,
      },
    });

    await expect(
      ws.save({ files: { 'libs/b/index.ts': `${b}import './typo';\n` } })
    ).rejects.toThrow(/Cannot resolve/);
    const { modifiedFiles } = await ws.save({ files: { 'libs/b/index.ts': b } });

    expect(modifiedFiles).toEqual({ B: ['libs/b/index.ts'] });
  });

  it('an empty modifiedFiles means nothing changed, so nothing is built', async () => {
    const ws = await createWorkspace();

    const { rebuilt } = await ws.save({ files: {}, modified: [] });

    expect(rebuilt).toEqual([]);
    await ws.expectMatchesFullBuild();
  });

  it('an empty modifiedFiles still builds what a failed run left, told of its files', async () => {
    const ws = await createWorkspace();
    ws.failNext('B');
    await expect(
      ws.save({
        files: { 'libs/b/index.ts': `${FIXTURE['libs/b/index.ts']}export const n = 1;\n` },
      })
    ).rejects.toThrow('B failed');

    const { modifiedFiles } = await ws.save({ files: {}, modified: [] });

    expect(modifiedFiles).toEqual({ B: ['libs/b/index.ts'] });
    await ws.expectMatchesFullBuild();
  });

  // C's recorded answer names y.ts, so selecting asks about it; only B's build asks about other.ts.
  describe.each([
    ['selects', 'y.ts', {}, []],
    ['bundles', 'other.ts', { 'libs/b/index.ts': B_OTHER }, ['B']],
  ])('an analyzer that throws while a run %s', (_, unreadable, files, attempted) => {
    it.each([
      ['', undefined],
      [', with a caching bundler', CACHING],
    ])('fails that run, and the next one makes up for it%s', async (_, bundler) => {
      let failing = false;
      const standIn = standInAnalyzer(nodeIo);
      const ws = await createWorkspace(bundler, {
        analyzer: async () => ({
          ...standIn,
          session: (...args) => {
            const session = standIn.session(...args);
            return {
              exports: (file, options) => {
                if (failing && path.basename(file) === unreadable)
                  throw new Error(`Could not read ${unreadable}`);
                return session.exports(file, options);
              },
            };
          },
        }),
      });
      const edited = { 'libs/a/y.ts': `export const y = 'y, edited';\n` };

      failing = true;
      const failed = ws.save({ files: { ...files, ...edited } });
      await expect(failed).rejects.toThrow(`Could not read ${unreadable}`);
      expect(ws.attempted()).toEqual(attempted);

      failing = false;
      await ws.save({ files: { 'docs/guide.md': '# later\n' } });
      await ws.expectMatchesFullBuild();
    });
  });

  // No later list can name what an unknown change was.
  it.each([
    ['fails before it builds C', false],
    ['is aborted early', true],
  ])('a build without modifiedFiles that %s is repeated in full', async (_, aborts) => {
    const ws = await createWorkspace(CACHING);
    if (!aborts) ws.failNext('A');
    await expect(
      ws.save({
        files: { 'libs/c/index.ts': `export const c = 'new';\n` },
        modified: 'unknown',
        signal: aborts ? AbortSignal.abort() : undefined,
      })
    ).rejects.toThrow(aborts ? /After shared bundles/ : /A failed/);

    const retry = await ws.save({ files: { 'docs/guide.md': '# later\n' } });
    await ws.expectMatchesFullBuild();
    const idle = await ws.save({ files: { 'docs/guide.md': '# last\n' } });

    expect(retry.rebuilt.sort()).toEqual(ALL);
    expect(idle.rebuilt).toEqual([]);
  });

  it('a file that left a bundle is told to its next build only', async () => {
    const ws = await createWorkspace();
    const save = (text: string) => ws.save({ files: { 'libs/b/index.ts': text } });

    await save(B_AWAY);
    const next = await save(`${B_AWAY}// edited\n`);
    const later = await save(B_AWAY);

    expect(next.modifiedFiles).toEqual({ B: ['libs/b/index.ts', 'shared/w.ts'] });
    expect(later.modifiedFiles).toEqual({ B: ['libs/b/index.ts'] });
  });
});

describe('bundle selection: what the watcher counts as created', () => {
  afterEach(() => vi.restoreAllMocks());

  const spec = 'libs/a/y.spec.ts';

  it('without a watcher, an edit to a file no bundle read counts as created', async () => {
    const ws = await createWorkspace();

    const { rebuilt } = await ws.save({
      files: { 'README.md': '# ws, edited\n' },
      watcher: false,
    });

    expect(rebuilt.sort()).toEqual(ALL);
  });

  // The adapter reports the failed run's files again; they still count as created.
  it('a failed run consumes nothing', async () => {
    const ws = await createWorkspace();

    ws.failNext('E');
    await expect(ws.save({ files: { [spec]: `export const ys = 1;\n` } })).rejects.toThrow(
      'E failed'
    );
    const { rebuilt } = await ws.save({ files: {}, modified: [spec] });

    expect(rebuilt.sort()).toEqual([...NEAR_A].sort());
    await ws.expectMatchesFullBuild();
  });

  it('a full build after a re-init consumes the creates before it', async () => {
    const ws = await createWorkspace();

    ws.change({ [spec]: `export const ys = 1;\n` });
    await ws.reinit();
    const full = await ws.save({ files: {}, modified: 'unknown' });
    const next = await ws.save({ files: {}, modified: [spec] });

    expect(full.rebuilt.sort()).toEqual(ALL);
    expect(next.rebuilt).toEqual([]);
    await ws.expectMatchesFullBuild();
  });

  it('a build without modifiedFiles consumes the creates before it', async () => {
    const ws = await createWorkspace();

    ws.change({ [spec]: `export const ys = 1;\n` });
    const all = await ws.save({ files: {}, modified: 'unknown' });
    const next = await ws.save({ files: {}, modified: [spec] });

    expect(all.rebuilt.sort()).toEqual(ALL);
    expect(next.rebuilt).toEqual([]);
  });

  it('a build without modifiedFiles after a clear() consumes the creates before it', async () => {
    const ws = await createWorkspace();

    ws.change({ [spec]: `export const ys = 1;\n` });
    const all = await ws.save({ files: {}, modified: 'unknown', clear: true });
    const next = await ws.save({ files: {}, modified: [spec] });

    expect(all.rebuilt.sort()).toEqual(ALL);
    expect(next.rebuilt).toEqual([]);
  });

  // B and C deep-import A's unpublished foo2/index.ts and inline it. foo2.ts is created while C
  // builds, and C reads it; B, which still inlines the shadowed foo2/index.ts, must rebuild too.
  it('a create an island already read still reaches its neighbourhood', async () => {
    const ws = await createWorkspace();
    const b = FIXTURE['libs/b/index.ts']!;
    const c = FIXTURE['libs/c/index.ts']!;
    await ws.save({
      files: {
        'libs/a/foo2/index.ts': `export const foo2 = 'dir';\n`,
        'libs/b/index.ts': `${b}import { foo2 } from '../a/foo2';\nexport const bf = foo2;\n`,
        'libs/c/index.ts': `${c}import { foo2 } from '../a/foo2';\nexport const cf = foo2;\n`,
      },
    });

    const foo2 = path.join(ws.root, 'libs/a/foo2.ts');
    const readText = nodeIo.readText.bind(nodeIo);
    vi.spyOn(nodeIo, 'readText').mockImplementation(file => {
      if (file.endsWith(path.join('libs', 'c', 'index.ts')) && !nodeIo.exists(foo2)) {
        ws.change({ 'libs/a/foo2.ts': `export const foo2 = 'file';\n` });
      }
      return readText(file);
    });
    const during = await ws.save({
      files: {
        'libs/c/index.ts': `${c}import { foo2 } from '../a/foo2';\nexport const cf = [foo2];\n`,
      },
    });
    vi.mocked(nodeIo.readText).mockRestore();
    const next = await ws.save({ files: {}, modified: ['libs/a/foo2.ts'] });

    expect(during.rebuilt).toEqual(['C']);
    expect(next.rebuilt.sort()).toEqual([...NEAR_A].sort());
    await ws.expectMatchesFullBuild();
  });
});

// A and C inline shared/q/index.ts, which shared/q.ts shadows once it exists.
describe.each([
  ["with core's watcher", undefined],
  ['without a watcher', false],
] as const)('bundle selection: a file created while a run builds, %s', (_, watcher) => {
  afterEach(() => vi.restoreAllMocks());

  const q = 'shared/q.ts';
  const created = { [q]: `export const q = 'file';\n` };
  const editC = (text: string) => ({
    'libs/c/index.ts': `${FIXTURE['libs/c/index.ts']}export const edited = '${text}';\n`,
  });

  it('a full build: the bundle built before it rebuilds', async () => {
    const ws = await createWorkspace();
    await ws.reinit();
    ws.beforeNext('C', () => {
      ws.change(created);
      // As a copy that keeps its dates.
      fs.utimesSync(path.join(ws.root, q), 1, 1);
    });
    await ws.save({ files: {}, watcher });

    const next = await ws.save({ files: {}, modified: [q], watcher });
    expect(next.rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();

    const edit = await ws.save({ files: { [q]: `export const q = 'edited';\n` }, watcher });
    expect(edit.rebuilt).toEqual(['A', 'C']);
  });

  it.each([
    ['skipped', []],
    ['built before it', ['libs/a/internal.ts']],
  ])('a rebuild: a bundle it %s rebuilds', async (_, alsoModified) => {
    const ws = await createWorkspace();
    ws.beforeNext('C', () => ws.change(created));
    const files = editC('once');
    const during = await ws.save({
      files,
      modified: [...Object.keys(files), ...alsoModified],
      watcher,
    });
    const next = await ws.save({ files: {}, modified: [q], watcher });

    expect(during.rebuilt).toEqual(alsoModified.length ? ['A', 'C'] : ['C']);
    expect(next.rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it('a failed run keeps it', async () => {
    const ws = await createWorkspace();
    ws.beforeNext('C', () => {
      ws.change(created);
      ws.failNext('E');
    });
    const files = { ...editC('once'), 'apps/e/home.ts': `${FIXTURE['apps/e/home.ts']}\n` };
    await expect(ws.save({ files, watcher })).rejects.toThrow('E failed');
    await expect(
      ws.save({ files: {}, modified: [q], watcher, signal: AbortSignal.abort() })
    ).rejects.toThrow(/Aborted/);

    const { rebuilt } = await ws.save({ files: {}, modified: [q], watcher });

    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it('created before the run, reported after it', async () => {
    const ws = await createWorkspace();
    await ws.save({
      files: { ...created, ...editC('once') },
      modified: ['libs/c/index.ts'],
      watcher,
    });
    // Its event still waits, so an unrelated save comes first.
    await ws.save({ files: editC('twice'), watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [q], watcher });

    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it('deleted before the run and restored during it', async () => {
    const ws = await createWorkspace();
    await ws.save({ files: created, watcher });
    ws.beforeNext('C', () => ws.change(created));
    await ws.save({ files: { [q]: null }, watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [q], watcher });

    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it.each([
    ['aborts', 'libs/n/index.ts', AbortSignal.abort()],
    ['fails', 'libs/c/index.ts', undefined],
  ])('created, then a run that %s before a bundle reads it', async (_, file, signal) => {
    const ws = await createWorkspace();
    ws.change(created);
    // Nothing can set a ctime, so the next run must start visibly later.
    await sleep(5);
    ws.failNext('C');
    const edit = { [file]: `${FIXTURE[file]}export const more = 1;\n` };
    await expect(ws.save({ files: edit, watcher, signal })).rejects.toThrow(/Aborted|C failed/);
    ws.beforeNext('C', () => {});
    await ws.save({ files: editC('once'), watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [q], watcher });

    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it('created, then read by a run told nothing changed', async () => {
    const ws = await createWorkspace();
    ws.failNext('C');
    await expect(ws.save({ files: editC('once'), watcher })).rejects.toThrow('C failed');
    ws.change(created);
    // Nothing can set a ctime, so the next run must start visibly later.
    await sleep(5);
    const during = await ws.save({ files: {}, modified: [], watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [q], watcher });

    expect(during.rebuilt).toEqual(['C']);
    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  // The failed run is told of the file, but no bundle's record names it.
  it('created before a failed run, deleted, and restored during a full build', async () => {
    const ws = await createWorkspace();
    ws.failNext('A');
    await expect(ws.save({ files: created, watcher })).rejects.toThrow('A failed');
    ws.beforeNext('C', async () => {
      // A file system's clock may lag, so the restore must come visibly later than the run's start.
      await sleep(20);
      ws.change(created);
    });
    await ws.save({ files: { [q]: null }, modified: 'unknown', watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [q], watcher });

    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it('deleted before an aborted run and restored during the next', async () => {
    const ws = await createWorkspace();
    await ws.save({ files: created, watcher });
    const signal = AbortSignal.abort();
    await expect(ws.save({ files: { [q]: null }, watcher, signal })).rejects.toThrow(/Aborted/);
    ws.beforeNext('C', () => ws.change(created));
    await ws.save({ files: editC('once'), watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [q], watcher });

    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it('in a folder deleted and reported as a folder, restored during the run', async () => {
    const ws = await createWorkspace();
    const part = 'libs/a/parts/p/index.ts';
    const files = { [part]: `export const p = 'p';\n` };
    const glob = `export const parts = import.meta.glob('../a/parts/*/index.ts');\n`;
    await ws.save({
      files: { ...files, 'libs/c/index.ts': `${FIXTURE['libs/c/index.ts']}${glob}` },
      watcher,
    });
    ws.beforeNext('C', () => ws.change(files));
    const during = await ws.save({ files: { 'libs/a/parts/p': null }, watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [part], watcher });

    expect(during.rebuilt).toEqual(['A', 'C']);
    expect(rebuilt).toEqual(expect.arrayContaining(['A', 'C']));
    await ws.expectMatchesFullBuild();
  });

  it('a file reported before a bundle read it is an edit at its next save', async () => {
    const ws = await createWorkspace();
    const extra = 'libs/c/extra.ts';
    await ws.save({ files: { [extra]: `export const e = 'e';\n` }, watcher });
    await ws.save({
      files: {
        'libs/c/index.ts': `${FIXTURE['libs/c/index.ts']}export { e } from './extra';\n`,
        'libs/d/more.ts': `export const more = 'more';\n`,
        'libs/d/index.ts': `export { more as d } from './more';\n`,
      },
      watcher,
    });

    for (const [file, bundle] of [
      [extra, 'C'],
      ['libs/d/more.ts', 'D'],
    ] as const) {
      const text = `export const e = 'edited', more = 'edited';\n`;
      expect((await ws.save({ files: { [file]: text }, watcher })).rebuilt).toEqual([bundle]);
    }
    await ws.expectMatchesFullBuild();
  });

  it('a symlinked folder gone at the start of a run and back during it keeps its spelling', async () => {
    const ws = await createWorkspace();
    const link = path.join(ws.root, 'libs/ext');
    const relink = () => fs.symlinkSync(path.join(ws.root, 'ext-src'), link, 'dir');
    const readsLink = (text: string) => ({
      'libs/c/index.ts': `${editC(text)['libs/c/index.ts']}export { e } from '../ext/e';\n`,
    });
    ws.change({ 'ext-src/e.ts': `export const e = 'e';\n` });
    relink();
    await ws.save({ files: readsLink('once'), watcher });
    fs.unlinkSync(link);
    ws.beforeNext('C', relink);
    await ws.save({ files: readsLink('twice'), watcher });

    const { rebuilt } = await ws.save({
      files: { 'ext-src/e.ts': `export const e = 'edited';\n` },
      modified: ['libs/ext/e.ts'],
      watcher,
    });

    expect(rebuilt).toContain('C');
    await ws.expectMatchesFullBuild();
  });

  it('a file saved while a run builds is an edit', async () => {
    const ws = await createWorkspace();
    const u = 'shared/u.ts';
    ws.beforeNext('C', () => ws.change({ [u]: `export const u = 'edited';\n` }));
    await ws.save({ files: editC('once'), watcher });

    const { rebuilt } = await ws.save({ files: {}, modified: [u], watcher });

    expect(rebuilt).toEqual(['B', 'C']);
    await ws.expectMatchesFullBuild();
  });
});

async function expectOracle(
  ws: Workspace,
  { oracle, stale, staleUntilInit, inputsDiffer }: Step
): Promise<void> {
  if (oracle === 'rebuildAll') await ws.expectMatchesRebuildAll({ stale });
  else await ws.expectMatchesFullBuild({ stale, inputsDiffer });
  if (staleUntilInit) await ws.expectMatchesFullBuild({ stale: staleUntilInit, inputsDiffer });
}
