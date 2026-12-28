import * as os from 'os';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import { expect, onTestFinished, vi } from 'vitest';
import { DECLARED_CONFIG_VERSION } from '../../config/with-native-federation.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { standInFactories } from '../../config/__test-helpers__/stand-in-providers.js';
import { createGraphBuildAdapter, type GraphAdapterOptions } from './graph-build-adapter.js';
import type { FederationBuilder, federationBuilder } from '../federation-builder.js';
import { createNfWatcherCore } from '../../utils/file-watcher.js';
import { toPosix } from '../../utils/path-patterns.js';

// The workspace every row starts from. Each library is a mapping package, so a bundle of its own;
// E is the exposed app. The comments say which row a file serves.
export const FIXTURE: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'ws', version: '1.0.0' }),
  'libs/n/index.ts': `export const n = 'n';\n`,
  // A re-exports N, and `s` from star.ts, which N can make ambiguous (row 5).
  'libs/a/index.ts': [
    `export { x } from './x';`,
    `export { z } from './z';`,
    `export { inner } from './internal';`,
    `export { foo } from './foo/index';`,
    `export { bar } from './bar';`,
    `export type { tv } from './tv';`,
    `export * from '@org/n';`,
    `export * from './star';`,
    `export const pages = import.meta.glob('./pages/*.ts');`,
    `export const widgets = import.meta.glob('./widgets/*.ts');`,
    `export const parts = import.meta.glob('./parts/*/index.ts');`,
    `import { q } from '../../shared/q';`,
    `export const aq = q;`,
    '',
  ].join('\n'),
  // x deep-imports the nested package's unpublished t (row 11).
  'libs/a/x.ts': `import { t } from './sub/t';\nexport const x = 'x' + t;\n`,
  'libs/a/z.ts': `export const z = 'z';\n`,
  // A re-export shim B deep-imports (row 6).
  'libs/a/t.ts': `export { z } from './z';\n`,
  'libs/a/y.ts': `export const y = 'y';\n`,
  // Inert until a file in the program imports it; then t.ts publishes more than A's barrel (row 7).
  'libs/a/re.ts': `declare module './t' {\n  export const extra: string;\n}\nexport const re = 're';\n`,
  'libs/a/tv.ts': `export const tv = 'tv';\n`,
  'libs/a/internal.ts': `export const inner = 'inner';\n`,
  'libs/a/other.ts': `export const other = 'other';\n`,
  'libs/a/star.ts': `export const s = 's';\n`,
  'libs/a/foo/index.ts': `export const foo = 'foo';\n`,
  // bar.ts shadows bar/index.ts until it is deleted (row 13); then B's import of it declines, as
  // A's barrel does not publish extra.
  'libs/a/bar.ts': `export const bar = 'bar';\n`,
  'libs/a/bar/index.ts': `export const bar = 'bar/index';\nexport const extra = 'extra';\n`,
  'libs/a/templates/card.html': `<p>a</p>\n`,
  'libs/a/x.spec.ts': `import { x } from './x';\n`,
  'libs/a/widgets/w1.ts': `export const w1 = 'w1';\n`,
  'libs/a/sub/index.ts': `export const st = 'st';\n`,
  'libs/a/sub/t.ts': `export const t = 't';\n`,
  'libs/b/index.ts': [
    `import { x } from '../a/x';`,
    `import { z } from '../a/t';`,
    `import { foo } from '../a/foo';`,
    `import { bar } from '../a/bar';`,
    `import { s } from '../a/star';`,
    `import { u } from '../../shared/u';`,
    `import { w } from '../../shared/w';`,
    `export const b = [x, z, foo, bar, s, u, w];`,
    `export const lazy = () => import('@org/a');`,
    // A compile-time read of A's file, outside B's inputs (row 35).
    `// embed: ../a/templates/card.html`,
    '',
  ].join('\n'),
  'libs/b/models.ts': `export interface Model { id: string }\n`,
  'libs/c/index.ts': [
    `import { y } from '../a/y';`,
    `import { tv } from '../a/tv';`,
    `import { u } from '../../shared/u';`,
    `import { w } from '../../shared/w';`,
    `import { q } from '../../shared/q';`,
    `import { v } from '../../shared/deep/v';`,
    `import { legacy } from './legacy';`,
    `export const c = [y, tv, u, w, q, v, legacy];`,
    '',
  ].join('\n'),
  'libs/c/legacy.js': `export const legacy = 'js';\n`,
  'libs/d/index.ts': `import { x } from '@org/a';\nexport const d = x;\n`,
  // A folder key: creating libs/f/src.ts moves it (row 15).
  'libs/f/src/index.ts': `export const f = 'f';\n`,
  'libs/util/package.json': JSON.stringify({
    name: '@org/util',
    version: '1.0.0',
    imports: { '#impl': './impl-a.ts' },
  }),
  'libs/util/index.ts': `import { impl } from '#impl';\nexport const util = impl;\n`,
  'libs/util/impl-a.ts': `export const impl = 'a';\n`,
  'libs/util/impl-b.ts': `export const impl = 'b';\n`,
  // Unmapped files the libraries inline.
  'shared/u.ts': `export const u = 'u';\n`,
  // One importer file inlined by B and C, deep-importing A (row 12).
  'shared/w.ts': `import { x } from '../libs/a/x';\nexport const w = x;\n`,
  'shared/q/index.ts': `export const q = 'q';\n`,
  'shared/deep/v/index.ts': `export const v = 'v';\n`,
  'apps/e/home.ts': [
    `import { a } from '@org/a';`,
    `import { n } from '@org/n';`,
    `import { b } from '@org/b';`,
    `import { c } from '@org/c';`,
    `import { d } from '@org/d';`,
    `import { f } from '@org/f';`,
    `import { st } from '@org/a/sub';`,
    `import { util } from '@org/util';`,
    `import { inner } from '../../libs/a/internal';`,
    `export const home = [a, n, b, c, d, f, st, util, inner];`,
    '',
  ].join('\n'),
  'tsconfig.base.json': `{ "compilerOptions": { "strict": true } }\n`,
  'config/tsconfig.app.json': `{ "extends": "../tsconfig.base.json" }\n`,
  'README.md': '# ws\n',
  'docs/guide.md': '# guide\n',
  'docs/old.md': '# old\n',
  'apps/other/main.ts': `export const other = 1;\n`,
};

const PACKAGES: Record<string, string> = {
  '@org/n': 'libs/n/index.ts',
  '@org/a': 'libs/a/index.ts',
  '@org/a/sub': 'libs/a/sub/index.ts',
  '@org/b': 'libs/b/index.ts',
  '@org/c': 'libs/c/index.ts',
  '@org/d': 'libs/d/index.ts',
  '@org/f': 'libs/f/src',
  '@org/util': 'libs/util/index.ts',
};

// What a row names a bundle by: its package, or E.
const LABELS: Record<string, string> = {
  '@org/n': 'N',
  '@org/a': 'A',
  '@org/a/sub': 'sub',
  '@org/b': 'B',
  '@org/c': 'C',
  '@org/d': 'D',
  '@org/f': 'F',
  '@org/util': 'util',
};
export const ALL = [...Object.values(LABELS), 'E'].sort();

const config = {
  $version: DECLARED_CONFIG_VERSION,
  name: 'workspace',
  exposes: { './Home': { file: './apps/e/home.ts' } },
  shared: {},
  sharedMappings: {
    packages: Object.fromEntries(
      Object.entries(PACKAGES).map(([name, file]) => [name, { entries: { [name]: file } }])
    ),
  },
  externals: [],
  platform: 'browser',
  chunkFiles: { prefix: 'chunk-', relative: true },
  features: { integrityHashes: true, strictImports: true },
};

let workspaces = 0;

// A builder from a module graph of its own, so the oracle shares no module state (memo
// tables, the muted logger) with the build under test.
async function freshBuilder(): Promise<typeof federationBuilder> {
  vi.resetModules();
  const { logger } = await import('../../utils/logger.js');
  for (const level of ['info', 'notice', 'measure', 'warn', 'error', 'debug', 'verbose'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  return (await import('../federation-builder.js')).federationBuilder;
}

export interface Save {
  // Paths relative to the workspace root; `null` deletes, a folder path included.
  files: Record<string, string | null>;
  // What modifiedFiles names, when not every key of `files`; 'unknown' leaves it out.
  modified?: string[] | 'unknown';
  // Build without core's watcher, so every file no bundle read counts as created.
  watcher?: false;
  // Clear the watcher's dirty set before building, as a loop that reads get() and clear()s first.
  clear?: true;
  signal?: AbortSignal;
}

export interface Workspace {
  root: string;
  // The labels of the bundles the save rebuilt, in build order, and the modifiedFiles each got.
  save(change: Save): Promise<{ rebuilt: string[]; modifiedFiles: Record<string, string[]> }>;
  // The selective build's output equals a fresh init and full build of the same disk, but for the
  // `stale` files (remoteEntry.json or an output file), a Limit the row names; so do its inputs,
  // unless the row says they differ.
  expectMatchesFullBuild(opts?: { stale?: string[]; inputsDiffer?: boolean }): Promise<void>;
  // For a save that changes what init read: equals a rebuild of every bundle on the same cache.
  expectMatchesRebuildAll(opts?: { stale?: string[] }): Promise<void>;
  // The next build of that bundle throws.
  failNext(label: string): void;
  // Runs the action right before the next build of that bundle, after the ones before it built.
  beforeNext(label: string, action: () => void | Promise<void>): void;
  // Writes the files and reports them to the watcher, without a build.
  change(files: Save['files']): void;
  // Inits the builder again, so the next save is a full build; the watcher stays.
  reinit(): Promise<void>;
  // The labels the last save asked the adapter to build, a failed save included.
  attempted(): string[];
}

export async function createWorkspace(
  adapterOptions: Omit<GraphAdapterOptions, 'io'> = {},
  {
    dev = true,
    providers = standInFactories(nodeIo),
  }: { dev?: boolean; providers?: Pick<NFAdapterOptions, 'navigator' | 'analysis'> } = {}
): Promise<Workspace> {
  const root = path.join(
    nodeIo.realpath(os.tmpdir()),
    `nf-workspace-${process.pid}-${++workspaces}`
  );
  nodeIo.removeDir(root);
  onTestFinished(() => nodeIo.removeDir(root));
  const abs = (rel: string) => path.join(root, rel);
  const write = (rel: string, text: string) => {
    nodeIo.mkdirp(path.dirname(abs(rel)));
    nodeIo.writeText(abs(rel), text);
  };
  for (const [rel, text] of Object.entries(FIXTURE)) write(rel, text);
  nodeIo.mkdirp(abs('libs/a/pages'));
  write('federation.config.mjs', `export default ${JSON.stringify(config)};`);
  const resolved = (opts: Omit<GraphAdapterOptions, 'io'>): GraphAdapterOptions => ({
    io: nodeIo,
    ...opts,
    ...(opts.readsConfig && {
      readsConfig: { ...opts.readsConfig, file: abs(opts.readsConfig.file) },
    }),
  });

  const options = (outputPath: string, cacheRoot: string): NFAdapterOptions => ({
    workspaceRoot: root,
    outputPath,
    federationConfig: 'federation.config.mjs',
    ...providers,
    cacheRoot,
    dev,
  });

  const adapter = createGraphBuildAdapter(resolved(adapterOptions));
  const labels = new Map<string, string>();
  const setup = adapter.setup.bind(adapter);
  adapter.setup = async (name, opts) => {
    const entry = path.relative(root, opts.entryPoints[0]!.fileName).split(path.sep).join('/');
    // A folder key arrives resolved to its index file.
    const pkg = Object.keys(PACKAGES).find(
      key => entry === PACKAGES[key] || entry.startsWith(`${PACKAGES[key]}/`)
    );
    labels.set(name, opts.kind === 'exposed' ? 'E' : LABELS[pkg!]!);
    return setup(name, opts);
  };
  const realBuild = adapter.build.bind(adapter);
  const build = vi.spyOn(adapter, 'build');

  // Core's watcher over the workspace, its events fired by save() rather than by the disk, so
  // what it classifies as created does not depend on fs.watch timing.
  let fire: (filename: string) => void = () => {};
  const watcher = createNfWatcherCore(nodeIo, {
    watch: (_, __, onEvent) => {
      fire = onEvent;
      return { close: () => {} };
    },
  });
  watcher.addPaths(root);

  const builder = await freshBuilder();
  let fb = await builder.init({ options: options('dist', '.cache'), adapter });
  // The first build that takes the watcher lists the workspace.
  await fb.build({ watcher });

  const published = (builder: FederationBuilder, outdir: string) => ({
    remoteEntry: JSON.parse(nodeIo.readText(abs(`${outdir}/remoteEntry.json`))),
    files: Object.fromEntries(
      builder.outputFiles.map(({ fileName }) => [
        fileName,
        nodeIo.readText(abs(`${outdir}/${fileName}`)),
      ])
    ),
  });

  const change = (files: Save['files']) => {
    for (const [rel, text] of Object.entries(files)) {
      if (text === null) nodeIo.removeDir(abs(rel));
      else write(rel, text);
      fire(rel);
    }
  };

  const beforeNext = (label: string, action: () => void | Promise<void>) => {
    build.mockImplementation(async (name, opts) => {
      if (labels.get(name) === label) {
        build.mockImplementation(realBuild);
        await action();
      }
      return realBuild(name, opts);
    });
  };

  return {
    root,
    attempted: () => build.mock.calls.map(([name]) => labels.get(name)!),
    beforeNext,
    failNext(label) {
      beforeNext(label, () => {
        throw new Error(`${label} failed`);
      });
    },
    async reinit() {
      fb = await builder.init({ options: options('dist', '.cache'), adapter });
    },
    change,
    async save({ files, modified = Object.keys(files), watcher: useWatcher, clear, signal }) {
      change(files);
      if (clear) watcher.clear();
      build.mockClear();
      await fb.build({
        ...(modified !== 'unknown' && { modifiedFiles: modified.map(abs) }),
        signal,
        ...(useWatcher !== false && { watcher }),
      });
      const calls = build.mock.calls.map(([name, opts]) => [labels.get(name)!, opts] as const);
      return {
        rebuilt: calls.map(([label]) => label),
        modifiedFiles: Object.fromEntries(
          calls.map(([label, opts]) => [
            label,
            (opts?.modifiedFiles ?? []).map(file => toPosix(path.relative(root, file))),
          ])
        ),
      };
    },
    async expectMatchesFullBuild({ stale = [], inputsDiffer = false } = {}) {
      const oracle = await (
        await freshBuilder()
      ).init({
        options: options('oracle', '.oracle-cache'),
        adapter: createGraphBuildAdapter(resolved(adapterOptions)),
      });
      await oracle.build();
      const expected = published(oracle, 'oracle');
      await oracle.close();
      expectSame(published(fb, 'dist'), expected, stale);
      if (!inputsDiffer) expect([...fb.inputs].sort()).toEqual([...oracle.inputs].sort());
    },
    async expectMatchesRebuildAll({ stale = [] } = {}) {
      const before = published(fb, 'dist');
      await fb.build();
      expectSame(before, published(fb, 'dist'), stale);
    },
  };
}

interface Published {
  remoteEntry: unknown;
  files: Record<string, string>;
}

function expectSame(actual: Published, expected: Published, stale: string[]): void {
  const names = new Set([...Object.keys(actual.files), ...Object.keys(expected.files)]);
  const differ = [...names].filter(name => actual.files[name] !== expected.files[name]);
  if (!isDeepStrictEqual(actual.remoteEntry, expected.remoteEntry)) differ.push('remoteEntry.json');
  expect(differ.sort()).toEqual([...stale].sort());
  if (stale.length === 0) expect(actual).toEqual(expected);
}
