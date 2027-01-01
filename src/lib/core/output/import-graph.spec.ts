import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { standInOptions } from '../../config/__test-helpers__/stand-in-analyzer.js';
import { withNativeFederation } from '../../config/with-native-federation.js';
import type {
  FederationConfig,
  NormalizedFederationConfig,
} from '../../domain/config/federation-config.contract.js';
import type { NFBundleOutput } from '../../domain/core/build-adapter.contract.js';
import type {
  FederationInfo,
  ImportGraph,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { allImports, readImports } from '../../utils/bare-specifier.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { EXPOSED_BUNDLE, mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
import { logger } from '../../utils/logger.js';
import { createRealBundlerAdapter } from '../__test-helpers__/real-bundler-adapter.js';
import { collectOutputFiles } from '../cache/federation-cache.js';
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

// In the app and in a shared package: a page only unused code imports, which shares a chunk with
// live code. The one of the app also imports an exposed module.
const DEAD_PAGE = {
  'app/common.ts': `export const common = { of: 'app' };`,
  'app/secret-page.ts': `
    import { common } from './common';
    export const secret = [common, () => import('./plain')];`,
  'app/pages.ts': `export const live = 'live'; export const open = () => import('./secret-page');`,
  'app/plain.ts': `
    import { common } from './common';
    import { live } from './pages';
    export const plain = [common, live];`,
  'node_modules/lib/common.js': `export const common = { of: 'lib' };`,
  'node_modules/lib/secret-lib.js': `export { common as secret } from './common.js';`,
  'node_modules/lib/pages.js': `
    export const live = 'live';
    export const open = () => import('./secret-lib.js');`,
  'node_modules/lib/index.js': `
    import { common } from './common.js';
    import { live } from './pages.js';
    export const lib = [common, live];`,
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
  const readOutput = (): Output => ({
    info: JSON.parse(nodeIo.readText(path.join(root, 'dist/remoteEntry.json'))) as FederationInfo,
    // Empty without the file; `graphFile` tells the two apart.
    ...(nodeIo.exists(graphFile)
      ? (({ files, bundles }: ImportGraph) => ({ graph: files, bundles }))(
          JSON.parse(nodeIo.readText(graphFile))
        )
      : { graph: {}, bundles: {} }),
  });

  return {
    graphFile,
    // The adapter reports an output whose base name matches `assets` as an asset.
    async build(
      config: Partial<FederationConfig> = {},
      {
        cacheRoot = '.cache',
        dev = true,
        assets,
      }: { cacheRoot?: string; dev?: boolean; assets?: RegExp } = {}
    ) {
      // A name of its own: Node caches a config module by its URL.
      const federationConfig = `federation.config.${builds++}.mjs`;
      const declared = withNativeFederation({ ...CONFIG, ...config });
      write(federationConfig, `export default ${JSON.stringify(declared)};`);
      const adapter = createRealBundlerAdapter({ root, minify: false });
      const { build } = adapter;
      adapter.build = async (...args) => {
        const { outputs, ...result } = await build(...args);
        const kindOf = (output: NFBundleOutput): NFBundleOutput =>
          assets?.test(path.basename(output.fileName))
            ? { fileName: output.fileName, kind: 'asset' }
            : output;
        return { ...result, outputs: outputs.map(kindOf) };
      };
      const setup = vi.spyOn(adapter, 'setup');
      const bundled = vi.spyOn(adapter, 'build');
      const fb = await federationBuilder.init({
        options: {
          workspaceRoot: root,
          outputPath: 'dist',
          federationConfig,
          ...standInOptions(nodeIo, 'tsconfig.json'),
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
          return { ...readOutput(), built: bundled.mock.calls.map(([name]) => name) };
        },
      };
    },
  };
}

let builds = 0;

type Graph = ImportGraph['files'];
interface Output {
  info: FederationInfo;
  graph: Graph;
  bundles: ImportGraph['bundles'];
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

// Every bundle's files sorted: their order says nothing.
const sorted = (bundles: ImportGraph['bundles']) =>
  Object.fromEntries(
    Object.entries(bundles).map(([name, { files, ...rest }]) => [
      name,
      { ...rest, files: [...files].sort() },
    ])
  );

const POOL = sharedBundleOf('p1', { build: 'pool', pool: 'p' }, 'browser');
const LIB = sharedBundleOf('lib', { build: 'package' }, 'browser');
const DATA = mappingBundleOf('@org/data');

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
    const { info, graph, bundles } = await build();
    const written = writes.mock.calls.map(([file]) => path.basename(file));

    expect(info.importGraph).toBe('nf-graph.json');
    expect(nodeIo.readText(graphFile)).toBe(JSON.stringify({ files: graph, bundles }));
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

  it('publishes what each file imports, a lazy import as dynamic', async () => {
    const { info, graph } = await createWorkspace().build();
    const one = graph[exposedFile(info, './One')]!;

    expect(graph[entryFile(info, 'p2')]!.static).toEqual(['p1']);
    expect(one.static).toEqual(expect.arrayContaining(['lib', 'p2', '@org/data']));
    const [lazy] = one.dynamic!;
    expect(graph[lazy!.slice(2)]).toEqual({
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

    expect(output.graph[lazyFile(output)]).toEqual({ static: ['p1'] });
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
      const { dynamic } = graph[entryFile(info, 'lib')]!;
      expect(graph[dynamic![0]!.slice(2)]).toEqual({});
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
    expect(rebuilt.built).not.toContain('exposed');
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
    expect(output.graph[exposedFile(output.info, './One')]!.dynamic).toEqual([
      bare ? chunkStem(chunks[0]!) : `./${chunks[0]}`,
    ]);
    expect(output.graph[chunks[0]!]!.name).toMatch(/^lazy-/);
  });

  it.each([true, false])('leaves out a page only unused code imports, dev %s', async dev => {
    const { build, graphFile } = createWorkspace(DEAD_PAGE);
    const { outputFiles } = await build({}, { dev, assets: /^secret-/ });

    expect(outputFiles.some(file => file.fileName.startsWith('secret-page'))).toBe(true);
    expect(nodeIo.readText(graphFile)).not.toContain('secret-');
  });

  it.each([
    { dev: true, relative: true },
    { dev: true, relative: false },
    { dev: false, relative: true },
    { dev: false, relative: false },
  ])('updates the imports of such a page, %o', async ({ dev, relative }) => {
    const { build, graphFile } = createWorkspace(DEAD_PAGE);
    const chunkFiles = { relative };
    const { info, outputFiles } = await build({ chunkFiles }, { dev, assets: /^secret-/ });
    const written = outputFiles.map(file => file.fileName);
    const importsOf = (file: string) =>
      allImports(readImports(nodeIo, path.join(path.dirname(graphFile), file), file)).map(
        specifier => info.chunkImports?.[specifier] ?? specifier.slice(2)
      );

    const pages = written.filter(file => /^secret-.*\.js$/.test(file)).sort();
    expect(pages).toEqual([
      expect.stringMatching(/^secret-lib-/),
      expect.stringMatching(/^secret-page-/),
    ]);
    const [lib, page] = pages.map(importsOf);
    expect(lib).toEqual([expect.stringMatching(/^chunk-/)]);
    expect(page).toHaveLength(2);
    expect(written).toEqual(expect.arrayContaining([...lib!, ...page!]));
  });

  it.each([true, false])(
    'lists the files of each bundle and how it was built, dev %s',
    async dev => {
      const { build } = createWorkspace(SPLIT_LIB);
      const cold = await build({}, { dev });
      const cached = await build({}, { dev });
      expect(cached.kinds).not.toContain('shared');

      for (const output of [cold, cached]) {
        const { info, graph, bundles } = output;
        const lib = entryFile(info, 'lib');
        expect(sorted(bundles)).toEqual({
          [POOL]: { build: 'pool', files: [entryFile(info, 'p1'), entryFile(info, 'p2')].sort() },
          [LIB]: { build: 'package', files: [lib, graph[lib]!.dynamic![0]!.slice(2)].sort() },
          [DATA]: { build: 'package', files: [entryFile(info, '@org/data')] },
          [EXPOSED_BUNDLE]: {
            build: 'exposed',
            files: [...info.exposes.map(e => e.outFileName), lazyFile(output)].sort(),
          },
        });
      }
    }
  );

  it("says 'pool' and 'all' of mappings, and lists no exposed bundle without modules", async () => {
    const { build } = createWorkspace({
      'libs/a.ts': `export const a = 'a';`,
      'libs/b.ts': `export const b = 'b';`,
    });
    const { info, bundles } = await build({
      exposes: {},
      shared: { packages: {} },
      sharedMappings: {
        packages: {
          '@org/data': {
            build: 'all',
            entries: { '@org/data': 'libs/data.ts' },
            secondaries: { include: ['@org/data'] },
          },
          // Joins the bundle of 'all', since it sets no `build`.
          '@org/a': { entries: { '@org/a': 'libs/a.ts' }, secondaries: { include: ['@org/a'] } },
          '@org/b': {
            build: 'pool',
            pool: 'ui',
            entries: { '@org/b': 'libs/b.ts' },
            secondaries: { include: ['@org/b'] },
          },
        },
      },
    });

    expect(sorted(bundles)).toEqual({
      [mappingBundleOf('', { build: 'all' })]: {
        build: 'all',
        files: [entryFile(info, '@org/a'), entryFile(info, '@org/data')].sort(),
      },
      [mappingBundleOf('', { build: 'pool', pool: 'ui' })]: {
        build: 'pool',
        files: [entryFile(info, '@org/b')],
      },
    });
  });

  it('replaces the files of a rebuilt bundle, and keeps those of the others', async () => {
    const { build } = createWorkspace();
    const first = await build();
    const lazyData = `export const more = () => import('./more');`;
    const added = await first.rebuild('libs/more.ts', `export const more = 'more';`);
    expect(added.bundles).toEqual(first.bundles);

    const rebuilt = await first.rebuild('libs/data.ts', `${lazyData} export const data = 'data';`);
    const fresh = await build();
    const data = entryFile(rebuilt.info, '@org/data');

    expect(rebuilt.built).toEqual([DATA]);
    expect(rebuilt.bundles).toEqual({
      ...first.bundles,
      [DATA]: { build: 'package', files: [data, rebuilt.graph[data]!.dynamic![0]!.slice(2)] },
    });
    expect(rebuilt.bundles).toEqual(fresh.bundles);
    expect((await first.rebuild('libs/data.ts', FILES['libs/data.ts']!)).bundles).toEqual(
      first.bundles
    );
  });

  it('lists a chunk that two bundles emit in both', async () => {
    const { graph, bundles } = await createWorkspace({
      'common/same.ts': `export const same = 'same';`,
      'libs/data.ts': `export const data = () => import('../common/same');`,
      'app/plain.ts': `export const plain = () => import('../common/same');`,
    }).build();
    const both = bundles[DATA]!.files.filter(file => bundles[EXPOSED_BUNDLE]!.files.includes(file));

    expect(both).toHaveLength(1);
    expect(graph).toHaveProperty([both[0]!]);
  });

  it('writes the graph of a cold build from a cache filled without it', async () => {
    const { build } = createWorkspace();
    await build({ features: { importGraph: false } });
    const cached = await build();
    expect(cached.kinds).not.toContain('shared');

    const cold = await build({}, { cacheRoot: '.empty-cache' });
    expect(cold.kinds).toContain('shared');
    expect(cached.graph).toEqual(cold.graph);
    expect(cached.bundles).toEqual(cold.bundles);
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
  const PUBLISHED = { shared: [], exposes: [{ key: './Cart', outFileName: 'Cart.js' }] };
  // The config fields the graph reads.
  const CONFIG = {
    platform: 'browser',
    shared: { lib: { build: 'package' } },
    sharedMappings: { '@org/data': {} },
  } as unknown as Pick<NormalizedFederationConfig, 'platform' | 'shared' | 'sharedMappings'>;
  const built = (files: OutputFile[]) => ({
    files,
    inputs: [],
    canonicalInputs: [],
    decisions: {},
  });
  const output = (fileName: string, chunk?: true): OutputFile => ({
    fileName,
    platform: 'browser',
    ...(chunk && { chunk }),
  });

  it('lists entries and chunks, not a worker or a script it could not read', () => {
    const outputFiles = [
      output('Cart.js'),
      output('chunk-A.js', true),
      output('worker.js'),
      output('gone.js', true),
    ];
    const federationCache = {
      cachePath: '.cache',
      builtBundles: { [EXPOSED_BUNDLE]: built(outputFiles), [DATA]: built([output('gone.js')]) },
    };
    const imports = {
      'Cart.js': { static: ['./chunk-A.js'] },
      'chunk-A.js': {},
      'worker.js': {},
    };

    expect(
      importGraph(CONFIG, { federationCache, dev: true }, PUBLISHED, outputFiles, imports)
    ).toEqual({
      files: { 'Cart.js': { static: ['./chunk-A.js'] }, 'chunk-A.js': {} },
      bundles: { exposed: { build: 'exposed', files: ['Cart.js', 'chunk-A.js'] } },
    });
  });

  it('gives a file that two bundles wrote one row, in both bundles', () => {
    const files = [output('x.js', true)];
    const federationCache = {
      cachePath: '.cache',
      sharedFiles: { [LIB]: files },
      builtBundles: { [DATA]: built(files) },
    };
    const outputFiles = collectOutputFiles(federationCache);

    expect(
      importGraph(CONFIG, { federationCache, dev: true }, PUBLISHED, outputFiles, { 'x.js': {} })
    ).toEqual({
      files: { 'x.js': {} },
      bundles: {
        [LIB]: { build: 'package', files: ['x.js'] },
        [DATA]: { build: 'package', files: ['x.js'] },
      },
    });
  });
});
