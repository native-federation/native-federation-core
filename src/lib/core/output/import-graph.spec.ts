import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { typescriptAnalysis, typescriptNavigator } from '../../../typescript.js';
import { withNativeFederation } from '../../config/with-native-federation.js';
import type { FederationConfig } from '../../domain/config/federation-config.contract.js';
import type { FederationInfo } from '../../domain/core/federation-info.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { createEsbuildAdapter } from '../__test-helpers__/esbuild-adapter.js';
import { federationBuilder } from '../federation-builder.js';
import { importGraph } from './import-graph.js';

const manifest = (name: string) =>
  JSON.stringify({ name, version: '1.0.0', type: 'module', exports: { '.': './index.js' } });

const FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'ws', version: '1.0.0', type: 'module' }),
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      module: 'esnext',
      moduleResolution: 'bundler',
      paths: { '@org/data': ['./libs/data.ts'] },
    },
  }),
  'node_modules/p1/package.json': manifest('p1'),
  'node_modules/p1/index.js': `export const p1 = 'p1';`,
  'node_modules/p2/package.json': manifest('p2'),
  'node_modules/p2/index.js': `import { p1 } from 'p1'; export const p2 = p1 + 'p2';`,
  'node_modules/lib/package.json': manifest('lib'),
  'node_modules/lib/index.js': `export const lib = 'lib';`,
  'libs/data.ts': `export const data = 'data';`,
  'app/one.ts': `
    import { lib } from 'lib';
    import { p2 } from 'p2';
    import { data } from '@org/data';
    export const run = async () => [lib, p2, data, (await import('./lazy')).lazy];`,
  'app/lazy.ts': `import { p1 } from 'p1'; export const lazy = 'lazy' + p1;`,
  'app/plain.ts': `export const plain = 'plain';`,
};

const CONFIG: FederationConfig = {
  name: 'ws',
  exposes: { './One': './app/one.ts', './chunk': './app/plain.ts' },
  shared: {
    packages: { p1: { build: 'pool', pool: 'p' }, p2: { build: 'pool', pool: 'p' }, lib: {} },
  },
  sharedMappings: { packages: { '@org/data': { entries: { '@org/data': 'libs/data.ts' } } } },
  features: { importGraph: true },
};

// A split file in a shared package.
const SPLIT_LIB = {
  'node_modules/lib/index.js': `export const lib = () => import('./more.js');`,
  'node_modules/lib/more.js': `export const more = 'more';`,
};

// A chunk the exposed modules share, imported statically only.
const COMMON_CHUNK = {
  'app/common.ts': `export const common = 'common';`,
  'app/one.ts': `
    import { common } from './common';
    export const run = async () => [common, (await import('./lazy')).lazy];`,
  'app/plain.ts': `export { common as plain } from './common';`,
};

function createWorkspace(overrides: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-import-graph-'));
  onTestFinished(() => nodeIo.removeDir(root));
  const write = (file: string, text: string) => {
    nodeIo.mkdirp(path.dirname(path.join(root, file)));
    nodeIo.writeText(path.join(root, file), text);
  };
  for (const [file, text] of Object.entries({ ...FILES, ...overrides })) write(file, text);
  const readInfo = (): FederationInfo =>
    JSON.parse(nodeIo.readText(path.join(root, 'dist/remoteEntry.json')));

  return {
    async build(config: Partial<FederationConfig> = {}, { cacheRoot = '.cache', dev = true } = {}) {
      // A name of its own: Node caches a config module by its URL.
      const federationConfig = `federation.config.${builds++}.mjs`;
      const declared = withNativeFederation({ ...CONFIG, ...config });
      write(federationConfig, `export default ${JSON.stringify(declared)};`);
      const adapter = createEsbuildAdapter({ root, minify: false });
      const setup = vi.spyOn(adapter, 'setup');
      const bundled = vi.spyOn(adapter, 'build');
      const fb = await federationBuilder.init({
        options: {
          workspaceRoot: root,
          outputPath: 'dist',
          federationConfig,
          tsConfig: 'tsconfig.json',
          navigator: typescriptNavigator,
          analysis: typescriptAnalysis,
          cacheRoot,
          dev,
        },
        adapter,
      });
      onTestFinished(() => fb.close());
      await fb.build();
      const results = await Promise.all(bundled.mock.results.map(result => result.value));
      return {
        info: readInfo(),
        outputFiles: fb.outputFiles,
        kinds: setup.mock.calls.map(([, { kind }]) => kind),
        // The chunks by the names the adapter gave them.
        reported: results.flatMap(({ outputs }) =>
          outputs
            .filter(({ kind }: { kind: string }) => kind === 'chunk')
            .map(({ fileName }: { fileName: string }) => path.basename(fileName))
        ),
        async rebuild(file: string, text: string) {
          write(file, text);
          bundled.mockClear();
          await fb.build({ modifiedFiles: [path.join(root, file)] });
          return { info: readInfo(), bundles: bundled.mock.calls.map(([name]) => name) };
        },
      };
    },
  };
}

let builds = 0;

const entryFile = ({ shared }: FederationInfo, name: string) =>
  shared.find(s => s.entries[name])!.entries[name]!;

const exposedFile = ({ exposes }: FederationInfo, key: string) =>
  exposes.find(e => e.key === key)!.outFileName;

// The file behind the first `import()` of `./One`, written relatively or as a bare stem.
const lazyFile = (info: FederationInfo) => {
  const specifier = info.graph![exposedFile(info, './One')]!.dynamic![0]!;
  return info.chunkImports?.[specifier] ?? specifier.slice(2);
};

const namedFiles = ({ graph }: FederationInfo) =>
  Object.keys(graph!).filter(file => graph![file]!.name);

// The marked files, and every file that is no published entry: here the two are the same.
const chunkFilesOf = ({ graph, shared, exposes }: FederationInfo) => {
  const entries = new Set([
    ...shared.flatMap(s => Object.values(s.entries)),
    ...exposes.map(e => e.outFileName),
  ]);
  const files = Object.keys(graph!);
  return {
    marked: files.filter(file => graph![file]!.chunk).sort(),
    others: files.filter(file => !entries.has(file)).sort(),
  };
};

describe('features.importGraph', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'notice').mockImplementation(() => {});
  });

  it('names the bundle of each file, one for a pool', async () => {
    const { info } = await createWorkspace().build();
    const of = (name: string) => info.graph![entryFile(info, name)]!.bundle;

    expect(of('p1')).toBe(of('p2'));
    expect(of('lib')).not.toBe(of('p1'));
    expect(info.graph![exposedFile(info, './One')]!.bundle).toBe('mapping-or-exposed');
  });

  it('publishes what each file imports, a lazy import as dynamic', async () => {
    const { info } = await createWorkspace().build();
    const one = info.graph![exposedFile(info, './One')]!;

    expect(info.graph![entryFile(info, 'p2')]!.static).toEqual(['p1']);
    expect(one.static).toEqual(expect.arrayContaining(['lib', 'p2', '@org/data']));
    const [lazy] = one.dynamic!;
    expect(info.graph![lazy!.slice(2)]).toEqual({
      bundle: 'mapping-or-exposed',
      chunk: true,
      name: expect.stringMatching(/^lazy-/),
      static: ['p1'],
    });
  });

  it('names a lazy chunk as the adapter reported it, hash included', async () => {
    const { info, reported } = await createWorkspace().build();
    const { name } = info.graph![lazyFile(info)]!;

    expect(name).toMatch(/^lazy-[A-Z0-9]+\.js$/);
    expect(reported).toContain(name);
    expect(namedFiles(info)).toEqual([lazyFile(info)]);
  });

  it('names no chunk that is only imported statically, and no entry', async () => {
    const { info } = await createWorkspace(COMMON_CHUNK).build();

    expect(chunkFilesOf(info).marked).toHaveLength(2);
    expect(namedFiles(info)).toEqual([lazyFile(info)]);
  });

  it('marks a split file of a shared bundle, also from the cache, and names none', async () => {
    const { build } = createWorkspace(SPLIT_LIB);
    const cold = await build();
    const cached = await build();
    expect(cold.kinds).toContain('shared');
    expect(cached.kinds).not.toContain('shared');

    for (const { info } of [cold, cached]) {
      const [split] = info.graph![entryFile(info, 'lib')]!.dynamic!;
      expect(info.graph![split!.slice(2)]).toEqual({
        bundle: info.graph![entryFile(info, 'lib')]!.bundle,
        chunk: true,
      });
    }
  });

  it('keeps the name of a lazy chunk when a rebuild skips its bundle', async () => {
    const { info, rebuild } = await createWorkspace().build();
    const rebuilt = await rebuild('libs/data.ts', `export const data = 'changed';`);

    expect(rebuilt.bundles).toContain(info.graph![entryFile(info, '@org/data')]!.bundle);
    expect(rebuilt.bundles).not.toContain('mapping-or-exposed');
    expect(rebuilt.info.graph![lazyFile(rebuilt.info)]).toEqual(info.graph![lazyFile(info)]);
    expect(rebuilt.info.graph![lazyFile(rebuilt.info)]!.name).toMatch(/^lazy-/);
  });

  it('marks chunks, and no entry', async () => {
    const { info } = await createWorkspace().build();
    const { marked, others } = chunkFilesOf(info);

    expect(marked).toHaveLength(1);
    expect(marked).toEqual(others);
    expect(info.graph![entryFile(info, 'p1')]).not.toHaveProperty('chunk');
  });

  it('marks no exposed module for being named like a chunk', async () => {
    // A production build names the module `chunk.<hash>.js`, which this prefix makes a chunk's name.
    const { info } = await createWorkspace().build(
      { chunkFiles: { prefix: 'chunk.' } },
      { dev: false }
    );
    const file = exposedFile(info, './chunk');

    expect(file).toMatch(/^chunk\.[\w-]+\.js$/);
    expect(chunkFilesOf(info).marked).toEqual([expect.stringMatching(/^chunk\./)]);
    expect(info.graph![file]).toEqual({ bundle: 'mapping-or-exposed' });
  });

  it.each([
    { chunkFiles: { prefix: 'part-' }, named: /^part-/, bare: false },
    { chunkFiles: { prefix: '' }, named: /^(?!chunk-)/, bare: false },
    { chunkFiles: { relative: false }, named: /^chunk-/, bare: true },
  ])('marks and names the same files with $chunkFiles', async ({ chunkFiles, named, bare }) => {
    const { info } = await createWorkspace().build({ chunkFiles });
    const { marked, others } = chunkFilesOf(info);

    expect(marked).toEqual([expect.stringMatching(named)]);
    expect(marked).toEqual(others);
    expect(Object.values(info.chunkImports ?? {})).toEqual(bare ? marked : []);
    expect(info.graph![marked[0]!]!.name).toMatch(/^lazy-/);
  });

  it('publishes the graph of a cold build from a cache filled without it', async () => {
    const { build } = createWorkspace();
    await build({ features: {} });
    const cached = await build();
    expect(cached.kinds).not.toContain('shared');

    const cold = await build({}, { cacheRoot: '.empty-cache' });
    expect(cold.kinds).toContain('shared');
    expect(cached.info).toEqual(cold.info);
  });

  it.each([{}, { importGraph: true }])(
    'keeps the output files free of the reported names with features %j',
    async features => {
      const { outputFiles } = await createWorkspace().build({ features });
      const keys = new Set(outputFiles.flatMap(file => Object.keys(file)));

      expect(outputFiles.some(file => file.chunk)).toBe(true);
      expect([...keys].sort()).toEqual(['chunk', 'fileName', 'platform']);
    }
  );

  it('publishes no graph by default', async () => {
    const { info } = await createWorkspace().build({ features: {} });
    expect('graph' in info).toBe(false);
    expect(JSON.stringify(info)).not.toMatch(/builtAs|lazy-/);
  });
});

describe('importGraph', () => {
  const files = (...names: string[]) =>
    names.map(fileName => ({ fileName, platform: 'browser' as const }));
  const built = (...names: string[]) => ({
    files: files(...names),
    inputs: [],
    canonicalInputs: [],
    decisions: {},
  });

  // An adapter reports a web worker as an asset.
  it('marks no script the adapter did not report as a chunk', () => {
    const cache = { cachePath: '.cache', builtBundles: { app: built('worker.js') } };
    expect(importGraph(cache, { 'worker.js': {} })).toEqual({ 'worker.js': { bundle: 'app' } });
  });

  it('gives a file that two bundles wrote one key, naming one of them', () => {
    const cache = {
      cachePath: '.cache',
      sharedFiles: { a: files('x.js') },
      builtBundles: { b: built('x.js') },
    };
    const graph = importGraph(cache, { 'x.js': {} });

    expect(Object.keys(graph)).toEqual(['x.js']);
    expect(['a', 'b']).toContain(graph['x.js']!.bundle);
  });

  it('leaves out a file whose imports are unknown', () => {
    const cache = { cachePath: '.cache', sharedFiles: { a: files('a.js', 'a.js.map', 'gone.js') } };
    expect(Object.keys(importGraph(cache, { 'a.js': {} }))).toEqual(['a.js']);
  });
});
