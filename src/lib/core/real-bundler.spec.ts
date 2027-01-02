import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as nodeModule from 'module';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import { allImports } from '../utils/bare-specifier.js';
import { createNfWatcher, createNfWatcherCore, syncNfFileWatcher } from '../utils/file-watcher.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { matchesName, toPosix } from '../utils/path-patterns.js';
import { createRealBundlerAdapter } from './__test-helpers__/real-bundler-adapter.js';
import { sharedMappingDirs } from './build/resolve-shared-dirs.js';
import { expectChunks } from './__test-helpers__/expect-chunks.js';
import { federationBuilder, type FederationBuilder } from './federation-builder.js';
import type { MappingPackageConfig } from '../domain/config/federation-config.contract.js';
import type { FederationInfo, ImportGraph } from '../domain/core/federation-info.contract.js';

// Builds a workspace on disk with a real bundler through core: a rebuild must publish what a fresh
// full build of the same files does, and the output must run through core's import map.

// What a save can change; the sources and the text the app returns follow from it.
const INITIAL = {
  common: 0,
  lazy: 0,
  app: 0,
  // Whether a's barrel publishes hidden.ts: b imports it by path, so this flips b's import.
  published: true,
  // util.ts or util/index.ts.
  utilIsFolder: false,
  // A syntax error in b, which is built after a and before the exposed modules.
  broken: false,
};
type State = typeof INITIAL;

const sources = (s: State): Record<string, string> => ({
  'libs/a/index.ts': `
    export { value } from './value';
    export { util } from './util';
    ${s.published ? `export { hidden } from './hidden';` : ''}
    export const loadLazy = () => import('./lazy').then(m => m.lazy());`,
  // In no library: where two are built in one bundle, it is a chunk of both.
  'libs/common.ts': `export const common = 'common${s.common}';`,
  'libs/a/value.ts': `
    import { common } from '../common';
    export const value = { text: 'value ' + common };`,
  'libs/a/hidden.ts': `export const hidden = 'hidden';`,
  [s.utilIsFolder ? 'libs/a/util/index.ts' : 'libs/a/util.ts']: `export const util = 'util';`,
  // Two lazy chunks that import each other; value.ts lands in a static one.
  'libs/a/lazy.ts': `
    import { value } from './value';
    export const name = 'lazy${s.lazy}';
    export const lazy = async () => [value.text, name, await (await import('./back')).back()];`,
  'libs/a/back.ts': `export const back = async () => 'back to ' + (await import('./lazy')).name;`,
  'libs/b/index.ts': s.broken
    ? `export const = ;`
    : `
    import { value } from '../a/value';
    import { hidden } from '../a/hidden';
    import { util } from '../a/util';
    import { common } from '../common';
    export const b = { value, texts: [hidden, util, common] };`,
  'libs/c/index.ts': `
    import { hidden } from '../a/hidden';
    import { common } from '../common';
    import { b } from '@org/b';
    export const c = ['c', common, hidden, ...b.texts];`,
  'app/shared.ts': `export const app = 'app${s.app}';`,
  'app/one.ts': `
    import { increment } from 'esm-lib';
    import { cjs } from 'cjs-lib/';
    import { cjsMain } from 'cjs-main-lib';
    import { inlined } from 'inline-lib/';
    import onlyDefault from 'default-lib';
    import { value } from '@org/a';
    import { b } from '@org/b';
    import { app } from './shared';
    export const run = () => [app, cjs, cjsMain, inlined, onlyDefault, increment(), b.value === value, ...b.texts];`,
  'app/two.ts': `
    import { count } from 'esm-lib/extra';
    import { loadLazy } from '@org/a';
    import { c } from '@org/c';
    import { app } from './shared';
    export const run = async () => [app, count(), ...(await loadLazy()), ...c];`,
});

const returned = (s: State) => {
  const common = `common${s.common}`;
  const b = ['hidden', 'util', common];
  const lazy = [`value ${common}`, `lazy${s.lazy}`, `back to lazy${s.lazy}`];
  return [
    [`app${s.app}`, 'cjs', 'cjs main', 'inlined', 'only default', 1, true, ...b],
    [`app${s.app}`, 1, ...lazy, 'c', common, 'hidden', ...b],
  ];
};

const PACKAGES = {
  'package.json': JSON.stringify({ name: 'workspace', version: '1.0.0', type: 'module' }),
  'node_modules/esm-lib/package.json': JSON.stringify({
    name: 'esm-lib',
    version: '1.0.0',
    type: 'module',
    exports: { '.': './index.js', './extra': './extra.js' },
  }),
  'node_modules/esm-lib/index.js': `
    import 'cjs-lib/';
    export { increment } from './state.js';`,
  'node_modules/esm-lib/extra.js': `export { count } from './state.js';`,
  'node_modules/esm-lib/state.js': `
    let n = 0;
    export const increment = () => ++n;
    export const count = () => n;`,
  'node_modules/cjs-lib/package.json': JSON.stringify({ name: 'cjs-lib', version: '1.0.0' }),
  'node_modules/cjs-lib/index.js': `exports.cjs = require('./text.js');`,
  'node_modules/cjs-lib/text.js': `module.exports = 'cjs';`,
  // The extension wins over `type`.
  'node_modules/cjs-main-lib/package.json': JSON.stringify({
    name: 'cjs-main-lib',
    version: '1.0.0',
    type: 'module',
    main: 'index.cjs',
  }),
  'node_modules/cjs-main-lib/index.cjs': `exports.cjsMain = 'cjs main';`,
  // Not shared, so it is bundled.
  'node_modules/inline-lib/package.json': JSON.stringify({ name: 'inline-lib', version: '1.0.0' }),
  'node_modules/inline-lib/index.js': `exports.inlined = 'inlined';`,
  'node_modules/default-lib/package.json': JSON.stringify({
    name: 'default-lib',
    version: '1.0.0',
  }),
  'node_modules/default-lib/index.js': `
    Object.defineProperty(exports, '__esModule', { value: true });
    exports.default = 'only default';`,
};

// Below Node 22.15, which has no registerHooks, the output is compared but not run.
const canRun = 'registerHooks' in nodeModule;

// Runs both exposed modules in Node, resolving bare imports through importmap.json alone.
const RUN = `
  import { readFileSync } from 'node:fs';
  import { registerHooks } from 'node:module';
  import { pathToFileURL } from 'node:url';
  const { imports } = JSON.parse(readFileSync('importmap.json', 'utf8'));
  const base = pathToFileURL(process.cwd() + '/');
  registerHooks({
    resolve: (name, context, next) =>
      next(Object.hasOwn(imports, name) ? new URL(imports[name], base).href : name, context),
  });
  const results = [];
  for (const { outFileName } of JSON.parse(readFileSync('remoteEntry.json', 'utf8')).exposes) {
    results.push(await (await import(new URL(outFileName, base).href)).run());
  }
  console.log(JSON.stringify(results));`;

interface Mode {
  dev: boolean;
  relative: boolean;
  // What each library sets beside its entries.
  libraries?: Partial<
    Record<'a' | 'b' | 'c', Pick<MappingPackageConfig, 'build' | 'pool' | 'preload'>>
  >;
}

async function createWorkspace({ dev, relative, libraries = {} }: Mode) {
  const root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-real-bundler-'));
  onTestFinished(() => nodeIo.removeDir(root));
  const abs = (file: string) => path.join(root, file);
  const read = (file: string) => nodeIo.readText(abs(file));
  const write = (file: string, text: string) => {
    nodeIo.mkdirp(path.dirname(abs(file)));
    nodeIo.writeText(abs(file), text);
  };

  const problems: string[] = [];
  for (const level of ['info', 'notice', 'measure', 'warn', 'error', 'debug', 'verbose'] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      const text = args.join(' ');
      // The one warning a save asks for: the barrel stopped publishing hidden.ts.
      if (!state.published && text.includes('does not re-export hidden')) return;
      if (level === 'warn' || level === 'error') problems.push(text);
    });
  }

  const state = { ...INITIAL };
  const library = (name: 'a' | 'b' | 'c') => ({
    ...libraries[name],
    entries: { [`@org/${name}`]: `libs/${name}/index.ts` },
  });
  const config = withNativeFederation({
    name: 'app',
    exposes: { './One': './app/one.ts', './Two': './app/two.ts' },
    shared: {
      packages: {
        'esm-lib': { preload: true },
        'cjs-lib': {},
        'cjs-main-lib': {},
        'default-lib': {},
      },
    },
    sharedMappings: {
      packages: { '@org/a': library('a'), '@org/b': library('b'), '@org/c': library('c') },
    },
    chunkFiles: { relative },
    features: { integrityHashes: true },
  });
  const files = { ...PACKAGES, ...sources(state) };
  for (const [file, text] of Object.entries(files)) write(file, text);
  write('federation.config.mjs', `export default ${JSON.stringify(config)};`);

  // Builds that must publish the same share one cache folder: in development the bundler writes
  // its path into a CommonJS bundle.
  const init = async (outputPath: string, cacheRoot = '.cache') => {
    const adapter = createRealBundlerAdapter({ root, minify: !dev });
    const setup = vi.spyOn(adapter, 'setup');
    const fb = await federationBuilder.init({
      options: {
        workspaceRoot: root,
        outputPath,
        federationConfig: 'federation.config.mjs',
        ...standInOptions(nodeIo),
        cacheRoot,
        dev,
      },
      adapter,
    });
    return { fb, setups: () => setup.mock.calls.map(([, options]) => options) };
  };

  // Every written script is in the graph and in a bundle, and every import in it leads somewhere known.
  const expectWholeGraph = (files: Record<string, string>, written: string[]) => {
    const info: FederationInfo = JSON.parse(files['remoteEntry.json']!);
    const { files: graph, bundles }: ImportGraph = JSON.parse(files['nf-graph.json']!);
    const { shared, chunkImports = {} } = info;
    const names = [...shared.flatMap(s => Object.keys(s.entries)), ...(config.externals ?? [])];
    const known = (specifier: string) => {
      if (specifier.startsWith('./')) return specifier.slice(2) in graph;
      if (specifier in chunkImports) return chunkImports[specifier]! in graph;
      return names.some(name => matchesName(specifier, name));
    };

    expect(Object.keys(graph).sort()).toEqual(written.filter(f => f.endsWith('.js')).sort());
    const bundled = Object.values(bundles).flatMap(bundle => bundle.files);
    expect([...new Set(bundled)].sort()).toEqual(Object.keys(graph).sort());
    expect(
      Object.values(graph)
        .flatMap(allImports)
        .filter(s => !known(s))
    ).toEqual([]);
    expectChunks(info, graph);
  };

  const published = (fb: FederationBuilder, out: string) => {
    const written = fb.outputFiles.map(file => file.fileName);
    const files = Object.fromEntries(
      ['remoteEntry.json', 'importmap.json', 'nf-graph.json', ...written]
        .sort()
        .map(file => [file, read(`${out}/${file}`)])
    );
    expectWholeGraph(files, written);
    return { inputs: [...fb.inputs].sort(), files };
  };

  const { fb } = await init('dist');
  onTestFinished(() => fb.close());

  // Core's watcher, its events fired by save(), so nothing depends on fs.watch timing.
  let fire: (file: string) => void = () => {};
  const watcher = createNfWatcherCore(nodeIo, {
    watch: (_, __, onEvent) => {
      fire = onEvent;
      return { close: () => {} };
    },
  });
  onTestFinished(() => watcher.close());
  watcher.addPaths(root);
  await fb.build({ watcher });

  return {
    state,
    problems,
    published: () => published(fb, 'dist'),
    // What a new builder publishes for the files as they are, and the bundles it set up.
    async fresh(cacheRoot?: string) {
      const { fb, setups } = await init('fresh', cacheRoot);
      try {
        await fb.build();
        return { ...published(fb, 'fresh'), setups: setups() };
      } finally {
        await fb.close();
      }
    },
    async save(change: Partial<State>, { report = true } = {}) {
      const before = sources(state);
      const after = sources(Object.assign(state, change));
      const changed = Object.keys({ ...before, ...after }).filter(f => before[f] !== after[f]);
      for (const file of changed) {
        if (file in after) write(file, after[file]!);
        else nodeIo.remove(abs(file));
        fire(file);
      }
      await fb.build({ modifiedFiles: report ? changed.map(abs) : undefined, watcher });
    },
    run: () =>
      JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '-e', RUN], {
          cwd: abs('dist'),
          encoding: 'utf8',
        })
      ),
  };
}

type Workspace = Awaited<ReturnType<typeof createWorkspace>>;

async function expectMatchesFreshBuild(ws: Workspace) {
  const { setups: _, ...expected } = await ws.fresh();
  expect(ws.published()).toEqual(expected);
  expect(ws.problems).toEqual([]);
}

// Flips b's import of hidden.ts, moves util.ts and renames lazy chunks.
async function expectRebuild(ws: Workspace) {
  await ws.save({ published: false, utilIsFolder: true, lazy: 1 });
  await expectMatchesFreshBuild(ws);
  if (canRun) expect(ws.run()).toEqual(returned(ws.state));
}

describe.each<Mode & { mode: string }>([
  { mode: 'development', dev: true, relative: true },
  { mode: 'production', dev: false, relative: true },
  { mode: 'bare chunk imports', dev: false, relative: false },
])('real bundler: $mode', mode => {
  it('publishes a complete build that runs in Node', async () => {
    const ws = await createWorkspace(mode);
    const { files } = ws.published();
    const names = Object.keys(files);

    expect(ws.problems).toEqual([]);
    const scripts = names.filter(name => name.endsWith('.js'));
    expect(names.filter(name => name.endsWith('.map'))).toEqual(scripts.map(js => `${js}.map`));
    for (const js of scripts) {
      expect(files[js]).toContain(`//# sourceMappingURL=${js}.map`);
      const { version, file = js } = JSON.parse(files[`${js}.map`]!);
      expect({ version, file }).toEqual({ version: 3, file: js });
    }
    const info: FederationInfo = JSON.parse(files['remoteEntry.json']!);
    expect('chunkImports' in info).toBe(!mode.relative);
    // The sources import `cjs-lib/`, a name an import map refuses.
    expect(info.shared.flatMap(s => Object.keys(s.entries)).sort()).toEqual([
      '@org/a',
      '@org/b',
      '@org/c',
      'cjs-lib',
      'cjs-main-lib',
      'default-lib',
      'esm-lib',
      'esm-lib/extra',
    ]);
    const rows = Object.values(info.chunks!);
    expect(rows.filter(row => row.eager).map(row => row.packages)).toEqual([['esm-lib']]);
    expect(rows.filter(row => row.other).map(row => row.packages)).toEqual([['@org/a']]);
    if (canRun) expect(ws.run()).toEqual(returned(ws.state));
  });

  it('publishes the same from a filled cache', async () => {
    const ws = await createWorkspace(mode);
    const { setups, ...cached } = await ws.fresh();
    expect(new Set(setups.map(({ kind }) => kind))).toEqual(new Set(['mapping', 'exposed']));
    expect(cached).toEqual(ws.published());
  });

  it.skipIf(mode.dev)('publishes the same from an empty cache', async () => {
    const ws = await createWorkspace(mode);
    const { setups, ...rebuilt } = await ws.fresh('.empty-cache');
    expect(new Set(setups.map(({ kind }) => kind))).toEqual(
      new Set(['shared', 'mapping', 'exposed'])
    );
    expect(rebuilt).toEqual(ws.published());
  });

  // app/shared.ts changes in the failed run too, and the repair does not name it.
  it.each([true, false])('repairs a failed save, reported: %s', async report => {
    const ws = await createWorkspace(mode);
    await expect(ws.save({ broken: true, app: 1 }, { report })).rejects.toThrow('Build failed');
    ws.problems.length = 0;
    await ws.save({ broken: false });
    await expectMatchesFreshBuild(ws);
  });

  it('rebuilds a save as a fresh build does', async () =>
    expectRebuild(await createWorkspace(mode)));
});

describe.each<Pick<Mode, 'libraries'> & { grouping: string; bundles: string[][] }>([
  {
    grouping: "'all' with one 'package'",
    libraries: { a: { build: 'all', preload: true }, c: { build: 'package' } },
    bundles: [['_org_a.js', '_org_b.js'], ['_org_c.js']],
  },
  {
    grouping: "a pool beside 'all'",
    libraries: {
      a: { build: 'pool', pool: 'p', preload: true },
      b: { build: 'all' },
      c: { build: 'pool', pool: 'p' },
    },
    bundles: [['_org_a.js', '_org_c.js'], ['_org_b.js']],
  },
])('real bundler: $grouping', ({ libraries, bundles }) => {
  it.each([true, false])('rebuilds a save as a fresh build does, dev: %s', async dev => {
    const ws = await createWorkspace({ dev, relative: true, libraries });
    const { setups } = await ws.fresh();
    expect(
      setups
        .filter(({ kind }) => kind === 'mapping')
        .map(({ entryPoints }) => entryPoints.map(({ outName }) => outName))
    ).toEqual(bundles);
    const { chunks }: FederationInfo = JSON.parse(ws.published().files['remoteEntry.json']!);
    const row = Object.values(chunks!).find(({ packages = [] }) => packages.length === 2)!;
    expect(row.packages!.map(name => `${name.replace(/\W/g, '_')}.js`)).toEqual(bundles[0]);
    // libs/common.ts is one chunk, which both libraries of the bundle load.
    expect(row.eager!.length).toBeGreaterThan(0);
    expect(row.other!.length).toBeGreaterThan(0);
    // Alone, or an edit to a library would rebuild the bundle anyway.
    await ws.save({ common: 1 });
    await expectMatchesFreshBuild(ws);
    await expectRebuild(ws);
  });
});

// One shape of imports, built once: `app` is the exposed module, `packages` the shared mappings.
async function buildApp(
  app: string,
  libs: Record<string, string>,
  packages: Record<string, MappingPackageConfig>,
  features: { strictImports?: boolean } = {}
) {
  const root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-real-bundler-'));
  onTestFinished(() => nodeIo.removeDir(root));
  for (const level of ['info', 'notice', 'measure', 'warn', 'error', 'debug', 'verbose'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => {});
  }
  const config = withNativeFederation({
    name: 'app',
    exposes: { './App': './app.ts' },
    sharedMappings: { packages },
    features,
  });
  const files = {
    'package.json': PACKAGES['package.json'],
    'federation.config.mjs': `export default ${JSON.stringify(config)};`,
    'app.ts': app,
    ...libs,
  };
  for (const [file, text] of Object.entries(files)) {
    nodeIo.mkdirp(path.dirname(path.join(root, file)));
    nodeIo.writeText(path.join(root, file), text);
  }
  const init = async (outputPath: string) => {
    const fb = await federationBuilder.init({
      options: {
        workspaceRoot: root,
        outputPath,
        federationConfig: 'federation.config.mjs',
        ...standInOptions(nodeIo),
        cacheRoot: '.cache',
        dev: true,
      },
      adapter: createRealBundlerAdapter({ root, minify: false }),
    });
    onTestFinished(() => fb.close());
    await fb.build();
    return fb;
  };
  const fb = await init('dist');
  return {
    root,
    fb,
    init,
    async save(file: string, text: string) {
      nodeIo.writeText(path.join(root, file), text);
      await fb.build({ modifiedFiles: [path.join(root, file)] });
    },
    read: (file: string) => nodeIo.readText(path.join(root, 'dist', file)),
    run: () =>
      JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '-e', RUN], {
          cwd: path.join(root, 'dist'),
          encoding: 'utf8',
          stdio: 'pipe',
        })
      )[0],
  };
}

// Real watches: core's watcher over a library that is built or moved into place again.
describe('real bundler: a watched folder that is replaced', { timeout: 30_000 }, () => {
  const LIB = 'built/ui';

  async function watchLibrary(entry: string, before: Record<string, string>) {
    const inLib = (files: Record<string, string>, dir = LIB) =>
      Object.fromEntries(Object.entries(files).map(([file, text]) => [`${dir}/${file}`, text]));
    const { root, fb, init } = await buildApp(`export { ui } from '@org/ui';`, inLib(before), {
      '@org/ui': { entries: { '@org/ui': `${LIB}/${entry}` } },
    });
    const abs = (file: string) => path.join(root, file);
    const published = (fb: FederationBuilder, out: string) =>
      ['remoteEntry.json', ...fb.outputFiles.map(file => file.fileName)]
        .sort()
        .map(file => [file, nodeIo.readText(abs(`${out}/${file}`))]);

    const watcher = createNfWatcher({ pollIntervalMs: 100 });
    onTestFinished(() => watcher.close());
    watcher.addPaths(sharedMappingDirs(fb.config));
    await fb.build({ watcher });
    syncNfFileWatcher(watcher, fb.inputs);

    return {
      write(files: Record<string, string>, dir?: string) {
        for (const [file, text] of Object.entries(inLib(files, dir))) {
          nodeIo.mkdirp(path.dirname(abs(file)));
          nodeIo.writeText(abs(file), text);
        }
      },
      remove: () => nodeIo.removeDir(abs(LIB)),
      move: (from: string, to: string) => fs.renameSync(abs(from), abs(to)),
      reported: (file: string) =>
        vi.waitFor(() => expect([...watcher.get()]).toContain(toPosix(abs(`${LIB}/${file}`))), {
          timeout: 10_000,
          interval: 20,
        }),
      // `meanwhile` changes files the build has read, before the watcher hears of its inputs.
      async rebuild(meanwhile = () => {}) {
        const modifiedFiles = [...watcher.get()];
        watcher.clear();
        await fb.build({ modifiedFiles, watcher });
        meanwhile();
        syncNfFileWatcher(watcher, fb.inputs);
      },
      expectFresh: async () =>
        expect(published(fb, 'dist')).toEqual(published(await init('fresh'), 'fresh')),
    };
  }

  const ui = (from: string) => `import { text } from '${from}'; export const ui = () => text;`;
  const text = (value: string) => `export const text = '${value}';`;

  it('when the new build renamed a chunk', async () => {
    const ws = await watchLibrary('ui.mjs', { 'ui.mjs': ui('./a1.mjs'), 'a1.mjs': text('one') });

    ws.remove();
    ws.write({ 'ui.mjs': ui('./b2.mjs'), 'b2.mjs': text('two') });
    await ws.reported('b2.mjs');
    await ws.rebuild();
    await ws.expectFresh();

    ws.write({ 'b2.mjs': text('three') });
    await ws.reported('b2.mjs');
    await ws.rebuild();
    await ws.expectFresh();
  });

  it('when a rebuild read a nested file that was still being written', async () => {
    const ws = await watchLibrary('ui.mjs', { 'ui.mjs': `export const ui = () => 'one';` });

    ws.remove();
    await ws.reported('ui.mjs');
    ws.write({ 'ui.mjs': ui('./new/deep.mjs'), 'new/deep.mjs': text('half') });
    await ws.rebuild(() => ws.write({ 'new/deep.mjs': text('done') }));
    await ws.reported('new/deep.mjs');
    await ws.rebuild();
    await ws.expectFresh();
  });

  it('when a rename dropped a file, which comes back later', async () => {
    const index = `export { text as ui } from './s';`;
    const ws = await watchLibrary('index.ts', { 'index.ts': index, 's.ts': text('file') });

    ws.write({ 'index.ts': index, 's/index.ts': text('folder') }, 'next');
    ws.move(LIB, 'old');
    ws.move('next', LIB);
    await ws.reported('s/index.ts');
    await ws.rebuild();
    await ws.expectFresh();

    // Beside s/index.ts, so it wins: only a file known to be gone counts as created again.
    ws.write({ 's.ts': text('file again') });
    await ws.reported('s.ts');
    await ws.rebuild();
    await ws.expectFresh();
  });
});

// In a bundle of one library, core must not rewrite an import to that library's own names: the
// bundle would import itself and read its own exports before they are set.
describe('real bundler: a bundle of one library and its own names', () => {
  const x = `export const x = { name: 'x' };`;
  const w = (from: string) => `
    import { x } from '${from}';
    export const w = { name: 'w' + x.name, x };`;
  const a = { entries: { '@org/a': 'libs/a/index.ts' } };
  const b = { entries: { '@org/b': 'libs/b/index.ts' } };
  const twoEntries = {
    entries: { '@org/a': 'libs/a/index.ts', '@org/a/sub': 'libs/a/sub/index.ts' },
  };

  it.skipIf(!canRun).each([true, false])(
    'when a file of no library imports it back, with chunks: %s',
    async chunks => {
      const ws = await buildApp(
        `
        import { w, x } from '@org/a';
        export const run = () => [w.name, w.x === x];`,
        {
          'libs/a/index.ts': `
          export { w } from '../../shared/w';
          export { x } from './x';`,
          'libs/a/x.ts': x,
          'shared/w.ts': w('../libs/a/x'),
        },
        { '@org/a': { ...a, build: 'package', chunks } }
      );

      expect(ws.run()).toEqual(['wx', true]);
    }
  );

  it.skipIf(!canRun)('when a file imports its second entry point back', async () => {
    const ws = await buildApp(
      `
        import { a } from '@org/a';
        import { w, x } from '@org/a/sub';
        export const run = () => [a, w.name, w.x === x];`,
      {
        'libs/a/index.ts': `export const a = 'a';`,
        'libs/a/sub/index.ts': `
          export { w } from '../../../shared/w';
          export { x } from './x';`,
        'libs/a/sub/x.ts': x,
        'shared/w.ts': w('../libs/a/sub/x'),
      },
      { '@org/a': twoEntries }
    );

    expect(ws.run()).toEqual(['a', 'wx', true]);
  });

  it.skipIf(!canRun)('when an unpublished file of another library imports it back', async () => {
    const ws = await buildApp(
      `
        import { w, x } from '@org/a';
        import { b } from '@org/b';
        export const run = () => [w.name, w.x === x, b];`,
      {
        'libs/a/index.ts': `
          export { w } from '../b/w';
          export { x } from './x';`,
        'libs/a/x.ts': x,
        'libs/b/index.ts': `export const b = 'b';`,
        'libs/b/w.ts': w('../a/x'),
      },
      { '@org/a': a, '@org/b': b }
    );

    expect(ws.run()).toEqual(['wx', true, 'b']);
  });

  it.skipIf(!canRun)('when two of its entry points import each other', async () => {
    const ws = await buildApp(
      `
        import { fromX, y } from '@org/a/sub';
        import { fromY, x } from '@org/a';
        export const run = () => [fromX.name, fromX.x === x, fromY.name, fromY.y === y];`,
      {
        'libs/a/main/index.ts': `
          import { y } from '../sub/y';
          export { x } from './x';
          export const fromY = { name: 'from ' + y.name, y };`,
        'libs/a/main/x.ts': x,
        'libs/a/sub/index.ts': `
          import { x } from '../main/x';
          export { y } from './y';
          export const fromX = { name: 'from ' + x.name, x };`,
        'libs/a/sub/y.ts': `export const y = { name: 'y' };`,
      },
      {
        '@org/a': {
          entries: { '@org/a': 'libs/a/main/index.ts', '@org/a/sub': 'libs/a/sub/index.ts' },
        },
      }
    );

    expect(ws.run()).toEqual(['from x', true, 'from y', true]);
  });

  // Guard: without code splitting each entry would inline a copy of its own.
  it.skipIf(!canRun)('keeps one copy across two entry points without chunks', async () => {
    const ws = await buildApp(
      `
        import { x } from '@org/a';
        import { w } from '@org/a/sub';
        export const run = () => [w.name, w.x === x];`,
      {
        'libs/a/index.ts': `export { x } from './x';`,
        'libs/a/x.ts': x,
        'libs/a/sub/index.ts': `export { w } from '../../../shared/w';`,
        'shared/w.ts': w('../libs/a/x'),
      },
      { '@org/a': { ...twoEntries, chunks: false } }
    );

    expect(ws.run()).toEqual(['wx', true]);
  });

  // Guard: the runtime may take either library from another remote.
  it("keeps the other library's name in a bundle of several", async () => {
    const ws = await buildApp(
      `
        import { x } from '@org/a';
        import { bx } from '@org/b';
        export const run = () => [bx === x];`,
      {
        'libs/a/index.ts': `export { x } from './x';`,
        'libs/a/x.ts': x,
        'libs/b/index.ts': `
          import { x } from '../a/x';
          export const bx = x;`,
      },
      { '@org/a': { ...a, build: 'all' }, '@org/b': { ...b, build: 'all' } }
    );

    expect(ws.read('_org_b.js')).toContain('from "@org/a"');
    if (canRun) expect(ws.run()).toEqual([true]);
  });
});

// Entry points that import each other by path: each file runs once, unless the two need each other.
describe('real bundler: entry points in one folder', () => {
  const each = (entries: Record<string, string>, cfg: Omit<MappingPackageConfig, 'entries'> = {}) =>
    Object.fromEntries(
      Object.entries(entries).map(([name, file]) => [name, { ...cfg, entries: { [name]: file } }])
    );

  const counter = {
    'shared/utils.ts': `
      let n = 0;
      export const increment = () => ++n;
      export const count = () => n;`,
    'shared/state.ts': `
      import { count } from './utils';
      export const state = () => count();`,
    'shared/helper.ts': `
      import { count } from './utils';
      export const help = () => count();`,
  };
  const perFile = { '@shared/utils': 'shared/utils.ts', '@shared/state': 'shared/state.ts' };

  it.skipIf(!canRun).each<[string, Record<string, MappingPackageConfig>]>([
    ['a key per file, and a file without one', each(perFile)],
    ['a `*` key', each({ '@shared/*': 'shared/*' })],
    ["`build: 'all'`", each(perFile, { build: 'all' })],
    ["`build: 'all'` without chunks", each(perFile, { build: 'all', chunks: false })],
  ])('keep one state: %s', async (_, packages) => {
    const ws = await buildApp(
      `
        import { increment } from '@shared/utils';
        import { state } from '@shared/state';
        import { help } from './shared/helper';
        export const run = () => [increment(), state(), help()];`,
      counter,
      packages
    );

    expect(ws.run()).toEqual([1, 1, 1]);
  });

  const barrelAndModels = { '@org/ui': 'libs/ui/index.ts', '@org/ui/models': 'libs/ui/models.ts' };

  it.skipIf(!canRun).each<[string, Record<string, MappingPackageConfig>]>([
    ['a package each', each(barrelAndModels)],
    ['one package without chunks', { '@org/ui': { entries: barrelAndModels, chunks: false } }],
  ])('keep one class when the barrel re-exports the other: %s', async (_, packages) => {
    const ws = await buildApp(
      `
        import { Model } from '@org/ui';
        import { Model as Same } from '@org/ui/models';
        export const run = () => [Model === Same];`,
      {
        'libs/ui/index.ts': `export { Model } from './models';`,
        'libs/ui/models.ts': `export class Model {}`,
      },
      packages
    );

    expect(ws.run()).toEqual([true]);
  });

  // Loaded by name, button.js would read `theme` before the barrel sets it.
  it.skipIf(!canRun)('run when one reads the barrel that loads it', async () => {
    const ws = await buildApp(
      `
        import { theme, button } from '@org/ui';
        import { button as same } from '@org/ui/button';
        export const run = () => [theme.color, button, same];`,
      {
        'libs/ui/index.ts': `
          export { theme } from './theme';
          export { button } from './button';`,
        'libs/ui/theme.ts': `export const theme = { color: 'red' };`,
        'libs/ui/button/index.ts': `
          import { theme } from '../index';
          export const button = theme.color;`,
      },
      each({ '@org/ui': 'libs/ui/index.ts', '@org/ui/button': 'libs/ui/button/index.ts' })
    );

    expect(ws.run()).toEqual(['red', 'red', 'red']);
  });

  it.skipIf(!canRun)('run when a file another library inlines reads its own barrel', async () => {
    const ws = await buildApp(
      `
        import { a } from '@org/a';
        import { b } from '@org/b';
        export const run = () => [a, b];`,
      {
        'libs/a/index.ts': `
          export { x } from './x';
          import { v } from './v';
          export const a = v.name;`,
        'libs/a/x.ts': `export const x = { name: 'x' };`,
        'libs/a/v.ts': `
          import { x } from './index';
          export const v = { name: 'v' + x.name };`,
        'libs/b/index.ts': `
          import { v } from '../a/v';
          export const b = v.name;`,
      },
      each({ '@org/a': 'libs/a/index.ts', '@org/b': 'libs/b/index.ts' }, { build: 'all' })
    );

    expect(ws.run()).toEqual(['vx', 'vx']);
  });
});

// A bundler keeps a re-exported type of a bare import, since it can't see that it is one.
describe('real bundler: a name the shared file does not export', () => {
  const libs = { 'libs/a/index.ts': `export interface Props {}\nexport const a = 'a';` };
  const packages = { '@org/a': { entries: { '@org/a': 'libs/a/index.ts' } } };
  const app = `export { a as run } from '@org/a';`;
  const broken = `export { a as run, Props } from '@org/a';`;
  const message = "'@org/a' has no export 'Props' (imported by '";

  it('fails the first build', async () => {
    await expect(buildApp(broken, libs, packages)).rejects.toThrow(message);
  });

  it('only warns with `strictImports: false`', async () => {
    await buildApp(broken, libs, packages, { strictImports: false });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  it('is not looked for after the first success', async () => {
    const ws = await buildApp(app, libs, packages);
    await ws.save('app.ts', broken);
    expect(ws.read(JSON.parse(ws.read('remoteEntry.json')).exposes[0].outFileName)).toContain(
      'Props'
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
