import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { typescriptAnalysis, typescriptNavigator } from '../../../typescript.js';
import { withNativeFederation } from '../../config/with-native-federation.js';
import type { FederationConfig } from '../../domain/config/federation-config.contract.js';
import type { FederationInfo, GraphFile } from '../../domain/core/federation-info.contract.js';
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
  const graphFile = path.join(root, 'dist/nf-graph.json');
  const readOutput = () => ({
    info: JSON.parse(nodeIo.readText(path.join(root, 'dist/remoteEntry.json'))) as FederationInfo,
    // Empty without the file; `graphFile` tells the two apart.
    graph: (nodeIo.exists(graphFile) ? JSON.parse(nodeIo.readText(graphFile)) : {}) as Graph,
  });

  return {
    graphFile,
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
        ...readOutput(),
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
          return { ...readOutput(), bundles: bundled.mock.calls.map(([name]) => name) };
        },
      };
    },
  };
}

let builds = 0;

type Graph = Record<string, GraphFile>;
interface Output {
  info: FederationInfo;
  graph: Graph;
}

const entryFile = ({ shared }: FederationInfo, name: string) =>
  shared.find(s => s.entries[name])!.entries[name]!;

const exposedFile = ({ exposes }: FederationInfo, key: string) =>
  exposes.find(e => e.key === key)!.outFileName;

// The file behind the first `import()` of `./One`, written relatively or as a bare stem.
const lazyFile = ({ info, graph }: Output) => {
  const specifier = graph[exposedFile(info, './One')]!.dynamic![0]!;
  return info.chunkImports?.[specifier] ?? specifier.slice(2);
};

const namedFiles = ({ graph }: Output) => Object.keys(graph).filter(file => graph[file]!.name);

// Every file that is no published entry.
const chunkFilesOf = ({ info: { shared, exposes }, graph }: Output) => {
  const entries = new Set([
    ...shared.flatMap(s => Object.values(s.entries)),
    ...exposes.map(e => e.outFileName),
  ]);
  return Object.keys(graph).filter(file => !entries.has(file));
};

describe('features.importGraph', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'notice').mockImplementation(() => {});
  });

  it('names the file in remoteEntry.json, and writes it first, as compact JSON', async () => {
    const writes = vi.spyOn(nodeIo, 'writeText');
    const { build, graphFile } = createWorkspace();
    const { info, graph } = await build();
    const written = writes.mock.calls.map(([file]) => path.basename(file));

    expect(info.importGraph).toBe('nf-graph.json');
    expect(nodeIo.readText(graphFile)).toBe(JSON.stringify(graph));
    expect(written).toContain('nf-graph.json');
    expect(written.indexOf('nf-graph.json')).toBeLessThan(written.indexOf('remoteEntry.json'));
  });

  it.each([true, false])(
    'writes neither the file nor the field when off, and deletes an old file, dev %s',
    async dev => {
      const { build, graphFile } = createWorkspace();
      await build();
      expect(nodeIo.exists(graphFile)).toBe(true);

      const { info } = await build({ features: { importGraph: false } }, { dev });
      expect(info).not.toHaveProperty('importGraph');
      expect(nodeIo.exists(graphFile)).toBe(false);
    }
  );

  it('names the bundle of each file, one for a pool', async () => {
    const { info, graph } = await createWorkspace().build();
    const of = (name: string) => graph[entryFile(info, name)]!.bundle;

    expect(of('p1')).toBe(of('p2'));
    expect(of('lib')).not.toBe(of('p1'));
    expect(graph[exposedFile(info, './One')]!.bundle).toBe('mapping-or-exposed');
  });

  it('publishes what each file imports, a lazy import as dynamic', async () => {
    const { info, graph } = await createWorkspace().build();
    const one = graph[exposedFile(info, './One')]!;

    expect(graph[entryFile(info, 'p2')]!.static).toEqual(['p1']);
    expect(one.static).toEqual(expect.arrayContaining(['lib', 'p2', '@org/data']));
    const [lazy] = one.dynamic!;
    expect(graph[lazy!.slice(2)]).toEqual({
      bundle: 'mapping-or-exposed',
      name: expect.stringMatching(/^lazy-/),
      static: ['p1'],
    });
  });

  it('names a lazy chunk as the adapter reported it, hash included', async () => {
    const output = await createWorkspace().build();
    const { name } = output.graph[lazyFile(output)]!;

    expect(name).toMatch(/^lazy-[A-Z0-9]+\.js$/);
    expect(output.reported).toContain(name);
    expect(namedFiles(output)).toEqual([lazyFile(output)]);
  });

  it('names no chunk in a production build', async () => {
    const output = await createWorkspace().build({}, { dev: false });

    expect(output.graph[lazyFile(output)]).toEqual({
      bundle: 'mapping-or-exposed',
      static: ['p1'],
    });
    expect(namedFiles(output)).toEqual([]);
  });

  it('names no chunk that is only imported statically, and no entry', async () => {
    const output = await createWorkspace(COMMON_CHUNK).build();

    expect(chunkFilesOf(output)).toHaveLength(2);
    expect(namedFiles(output)).toEqual([lazyFile(output)]);
  });

  it('lists a split file of a shared bundle, also from the cache, without a name', async () => {
    const { build } = createWorkspace(SPLIT_LIB);
    const cold = await build();
    const cached = await build();
    expect(cold.kinds).toContain('shared');
    expect(cached.kinds).not.toContain('shared');

    for (const { info, graph } of [cold, cached]) {
      const { bundle, dynamic } = graph[entryFile(info, 'lib')]!;
      expect(graph[dynamic![0]!.slice(2)]).toEqual({ bundle });
    }
  });

  it('updates the file on a rebuild, and keeps the name of a chunk it did not build', async () => {
    const first = await createWorkspace().build();
    const rebuilt = await first.rebuild(
      'libs/data.ts',
      `import { lib } from 'lib'; export const data = lib;`
    );
    const data = entryFile(rebuilt.info, '@org/data');

    expect(first.graph[data]).not.toHaveProperty('static');
    expect(rebuilt.graph[data]!.static).toEqual(['lib']);
    expect(rebuilt.bundles).not.toContain('mapping-or-exposed');
    expect(rebuilt.graph[lazyFile(rebuilt)]).toEqual(first.graph[lazyFile(first)]);
    expect(rebuilt.graph[lazyFile(rebuilt)]!.name).toMatch(/^lazy-/);
  });

  it.each([
    { chunkFiles: { prefix: 'part-' }, named: /^part-/, bare: false },
    { chunkFiles: { prefix: '' }, named: /^(?!chunk-)/, bare: false },
    { chunkFiles: { relative: false }, named: /^chunk-/, bare: true },
  ])('names the same chunk with $chunkFiles', async ({ chunkFiles, named, bare }) => {
    const output = await createWorkspace().build({ chunkFiles });
    const chunks = chunkFilesOf(output);

    expect(chunks).toEqual([expect.stringMatching(named)]);
    expect(Object.values(output.info.chunkImports ?? {})).toEqual(bare ? chunks : []);
    expect(output.graph[chunks[0]!]!.name).toMatch(/^lazy-/);
  });

  it('writes the graph of a cold build from a cache filled without it', async () => {
    const { build } = createWorkspace();
    await build({ features: { importGraph: false } });
    const cached = await build();
    expect(cached.kinds).not.toContain('shared');

    const cold = await build({}, { cacheRoot: '.empty-cache' });
    expect(cold.kinds).toContain('shared');
    expect(cached.graph).toEqual(cold.graph);
    expect(cached.info).toEqual(cold.info);
  });

  it.each([true, false])(
    'keeps the output files free of the graph and the reported names, importGraph %s',
    async importGraph => {
      const { outputFiles } = await createWorkspace().build({ features: { importGraph } });
      const keys = new Set(outputFiles.flatMap(file => Object.keys(file)));

      expect(outputFiles.some(file => file.chunk)).toBe(true);
      expect(outputFiles.map(file => file.fileName)).not.toContain('nf-graph.json');
      expect([...keys].sort()).toEqual(['chunk', 'fileName', 'platform']);
    }
  );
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

  it('gives a file that two bundles wrote one key, naming one of them', () => {
    const federationCache = {
      cachePath: '.cache',
      sharedFiles: { a: files('x.js') },
      builtBundles: { b: built('x.js') },
    };
    const graph = importGraph({ federationCache, dev: true }, { 'x.js': {} });

    expect(Object.keys(graph)).toEqual(['x.js']);
    expect(['a', 'b']).toContain(graph['x.js']!.bundle);
  });

  it('leaves out a file whose imports are unknown', () => {
    const sharedFiles = { a: files('a.js', 'a.js.map', 'gone.js') };
    const federationCache = { cachePath: '.cache', sharedFiles };
    expect(Object.keys(importGraph({ federationCache, dev: true }, { 'a.js': {} }))).toEqual([
      'a.js',
    ]);
  });
});
