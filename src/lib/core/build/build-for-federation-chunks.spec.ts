import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered, type FlatEntry } from '../../config/__test-helpers__/shared-packages.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type {
  DenseSharedInfo,
  FederationInfo,
} from '../../domain/core/federation-info.contract.js';
import { prepareSkipList } from '../../config/default-skip-list.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { createFederationCache } from '../cache/federation-cache.js';
import { createFakeBuildAdapter } from './__test-helpers__/fake-build-adapter.js';
import { setBuildAdapter } from './build-adapter.js';
import { buildForFederation } from './build-for-federation.js';
import { rebuildForFederation } from './rebuild-for-federation.js';
import { toChunkImport } from '../../domain/core/chunk.js';
import { typescriptInstances } from '../../typescript/__test-helpers__/typescript-providers.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

// The real build path, unmocked from the plan to remoteEntry.json on disk: only the bundler is
// faked. It writes what esbuild would, relative `./chunk-*.js` imports between its own files, and
// core does the rest (rewriting to `@nf-internal/*`, renaming chunks by content, densify).
//
// Every expectation below is written by hand from the import graph of the fixture, never by
// lexing the output: a lexer-based oracle would repeat the implementation's walk and share its
// mistakes. Chunks core renames by content are looked up by a marker comment in their bytes.

let workspaceRoot: string;
let dist: string;

// chart-lib is installed in the workspace, so its two entry points resolve through its exports.
const chartFile = (file: string) => path.join(workspaceRoot, 'node_modules/chart-lib', file);
const TSLIB = '/pkgs/tslib/tslib.js';
const TINY = '/pkgs/tiny-lib/index.js';
const MY_LIB = 'libs/my-lib/index.ts';
const sourceOf = (file: string) => path.resolve(workspaceRoot, file);

// The bundler's output, per entry source file; chunk names carry an 8-character bundler hash.
const entryCode = (): Record<string, string> => ({
  [chartFile('index.js')]:
    `/* chart */ import './chunk-CHARTAAA.js'; export const lazy = () => import('./chunk-LAZYAAAA.js');`,
  // import.meta is no import, so it adds nothing to the closure.
  [chartFile('extras.js')]:
    `/* extras */ import 'chart-lib'; import './chunk-EXTRASAA.js'; export const url = import.meta.url;`,
  [TSLIB]: `/* tslib */ import './chunk-TSLIBAAA.js'; import './chunk-COMMONAA.js';`,
  [TINY]: `/* tiny */ export {};`,
  [MY_LIB]: `/* my-lib */ import './chunk-MYLIBAAA.js';`,
  [sourceOf('src/home.ts')]:
    `/* home */ import 'chart-lib'; import './chunk-HOMEAAAA.js'; export const route = () => import('./chunk-ROUTEAAA.js');`,
  [sourceOf('src/cart.ts')]:
    `/* cart */ import { s } from './chunk-SHAREDAA.js'; import './chunk-COMMONAA.js'; export { s };`,
});

// The chunks a bundle emits for each of its entries. A bundle holding several entries emits the
// union, so where an entry is built decides nothing about which chunks it reaches.
const chunksOf = (): Record<string, Record<string, string>> => ({
  [chartFile('index.js')]: {
    'chunk-CHARTAAA.js': `/* chart-core */ import './chunk-CHARTBBB.js';`,
    // A relative import() between chunks: reached, but not initially.
    'chunk-CHARTBBB.js': `/* chart-deep */ export const later = () => import('./chunk-DEEPLAZY.js');`,
    'chunk-DEEPLAZY.js': `/* chart-deep-lazy */ export {};`,
    'chunk-LAZYAAAA.js': `/* chart-lazy */ export {};`,
  },
  [chartFile('extras.js')]: { 'chunk-EXTRASAA.js': `/* extras-core */ export {};` },
  [TSLIB]: {
    'chunk-TSLIBAAA.js': `/* tslib-core */ export {};`,
    // The same bytes as the exposed build's copy, so content naming gives both one file.
    'chunk-COMMONAA.js': `/* common */ export {};`,
  },
  [MY_LIB]: { 'chunk-MYLIBAAA.js': `/* my-lib-core */ export {};` },
  [sourceOf('src/home.ts')]: {
    'chunk-HOMEAAAA.js': `/* home-core */ import './chunk-SHAREDAA.js';`,
    'chunk-SHAREDAA.js': `/* exposed-shared */ export const s = 1;`,
    'chunk-ROUTEAAA.js': `/* home-route */ export {};`,
    // A source map and an asset are output files too, never chunks.
    'home.js.map': '{}',
    'styles.css': '',
  },
  [sourceOf('src/cart.ts')]: {
    'chunk-SHAREDAA.js': `/* exposed-shared */ export const s = 1;`,
    'chunk-COMMONAA.js': `/* common */ export {};`,
  },
});

function bundlerAdapter() {
  const code = entryCode();
  const chunks = chunksOf();
  const written = new Map<string, string>();
  const adapter = createFakeBuildAdapter({
    io: nodeIo,
    results: name => {
      const { options } = [...adapter.calls.setup].reverse().find(s => s.name === name)!;
      const files = new Map<string, string>();
      for (const ep of options.entryPoints) {
        files.set(path.join(options.outdir, ep.outName), code[ep.fileName]!);
        for (const [file, text] of Object.entries(chunks[ep.fileName] ?? {})) {
          files.set(path.join(options.outdir, file), text);
        }
      }
      for (const [file, text] of files) written.set(file, text);
      return [...files.keys()].map(fileName => ({ fileName }));
    },
    contents: fileName => written.get(fileName)!,
  });
  return adapter;
}

const shared = (entryPoint: string, overrides: Partial<FlatEntry> = {}): FlatEntry => ({
  singleton: true,
  strictVersion: true,
  requiredVersion: '^1.0.0',
  version: '1.0.0',
  platform: 'browser' as const,
  build: 'default' as const,
  packageInfo: { entryPoint, version: '1.0.0', esm: true },
  ...overrides,
});

function makeConfig() {
  const { packageInfo: _packageInfo, ...chart } = shared('', {
    preload: true,
    packageJson: chartFile('package.json'),
  });
  const config: NormalizedFederationConfig = {
    name: 'mfe',
    exposes: {
      './Home': { file: './src/home.ts' },
      './Cart': { file: './src/cart.ts' },
    },
    shared: clustered({
      'chart-lib': chart,
      'chart-lib/extras': chart,
      tslib: shared(TSLIB),
      'tiny-lib': shared(TINY),
    }),
    sharedMappings: mappingPackages({ 'my-lib': MY_LIB }),
    skip: prepareSkipList([]),
    chunks: true,
    externals: [],
    chunkNames: { importPrefix: '@nf-internal', filePrefix: 'chunk-' },
    features: {
      mappingVersion: false,
      ignoreUnusedDeps: false,
      integrityHashes: false,
      // Fails the build on any bare import remoteEntry.json does not declare.
      strictImports: true,
    },
  };
  return config;
}

function makeFedOptions(): NormalizedFederationOptions {
  return {
    workspaceRoot,
    outputPath: 'dist',
    federationConfig: 'federation.config.js',
    entryPoints: [],
    federationCache: {
      ...createFederationCache(path.join(workspaceRoot, '.cache')),
      ...typescriptInstances(nodeIo),
    },
  };
}

const BARE_IMPORTS = ['chart-lib', 'chart-lib/extras', 'tslib', 'tiny-lib'];

const readPublished = () =>
  JSON.parse(fs.readFileSync(path.join(dist, 'remoteEntry.json'), 'utf-8')) as FederationInfo;

async function build(fedOptions = makeFedOptions(), config = makeConfig()) {
  const adapter = bundlerAdapter();
  setBuildAdapter(adapter);
  const returned = await buildForFederation(config, fedOptions, BARE_IMPORTS);
  return { returned, published: readPublished(), adapter };
}

// The published name of the one file in dist whose bytes carry `/* marker */`.
function fileWith(marker: string): string {
  const matches = fs
    .readdirSync(dist)
    .filter(file => /\.js$/.test(file))
    .filter(file => fs.readFileSync(path.join(dist, file), 'utf-8').includes(`/* ${marker} */`));
  expect(matches, marker).toHaveLength(1);
  return matches[0]!;
}

const exposedChunks = (info: FederationInfo) =>
  Object.fromEntries(info.exposes.map(e => [e.key, e.chunks]));

const row = (marker: string, initial: boolean) => {
  const file = fileWith(marker);
  return [toChunkImport(file), initial ? { file, initial } : { file }];
};

const record = (info: FederationInfo, packageName: string) =>
  info.shared.find(s => s.packageName === packageName) as DenseSharedInfo;

describe('buildForFederation — published chunk closures', () => {
  beforeEach(() => {
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-closures-'));
    dist = path.join(workspaceRoot, 'dist');
    fs.mkdirSync(dist);
    fs.mkdirSync(chartFile(''), { recursive: true });
    fs.writeFileSync(
      chartFile('package.json'),
      JSON.stringify({
        name: 'chart-lib',
        version: '1.0.0',
        type: 'module',
        exports: { '.': './index.js', './extras': './extras.js' },
      })
    );
    for (const file of ['index.js', 'extras.js']) fs.writeFileSync(chartFile(file), '');
    for (const level of ['info', 'notice', 'measure', 'warn'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  // The entries import `@nf-internal/*`, while chunk-to-chunk imports stay relative; both resolve,
  // and chunks are renamed by content.
  it('lists the dense chunks of each exposed module', async () => {
    const { published } = await build();

    const home = published.exposes.find(e => e.key === './Home')!.outFileName;
    expect(fs.readFileSync(path.join(dist, home), 'utf-8')).toContain('@nf-internal/chunk-');
    expect(exposedChunks(published)).toEqual({
      './Home': Object.fromEntries([
        row('home-core', true),
        row('exposed-shared', true),
        row('home-route', false),
      ]),
      './Cart': Object.fromEntries([row('exposed-shared', true), row('common', true)]),
    });
    expect(fileWith('home-core')).not.toBe('chunk-HOMEAAAA.js');
  });

  // chart-lib/extras is a second entry: initial is the union of both entries' static closures, and
  // a chunk only an import() reaches, directly or from inside another chunk, is listed without it.
  it('lists the chunks each shared record reaches from all of its entries', async () => {
    const { published } = await build();

    expect(record(published, 'chart-lib').chunks).toEqual(
      Object.fromEntries([
        row('chart-core', true),
        row('chart-deep', true),
        row('extras-core', true),
        row('chart-lazy', false),
        row('chart-deep-lazy', false),
      ])
    );
  });

  it('lists the chunks of a mapping record', async () => {
    const { published } = await build();

    expect(record(published, 'my-lib').chunks).toEqual(
      Object.fromEntries([row('my-lib-core', true)])
    );
  });

  it('lists a chunk an exposed module and a shared record both reach in both maps', async () => {
    const { published } = await build();
    const [key, entry] = row('common', true);

    expect(record(published, 'tslib').chunks).toHaveProperty([key as string], entry);
    expect(published.exposes.find(e => e.key === './Cart')!.chunks).toHaveProperty(
      [key as string],
      entry
    );
  });

  it('writes initial only as true and omits an empty map', async () => {
    const { published } = await build();

    expect(record(published, 'tiny-lib')).not.toHaveProperty('chunks');
    expect(JSON.stringify(published)).not.toContain('"initial":false');
  });

  // Each record lists its own chunks, so a bundle name or a list per bundle has nothing to add.
  it('publishes no top-level chunks, no bundle and no chunk record', async () => {
    const { published } = await build();

    expect(published).not.toHaveProperty('chunks');
    for (const shared of published.shared) {
      expect(shared).not.toHaveProperty('bundle');
      expect(shared).not.toHaveProperty('outFileName');
      expect(shared.packageName).not.toMatch(/^@nf-internal\//);
    }
  });

  it('publishes preload only on the packages configured with it', async () => {
    const { published } = await build();

    expect(record(published, 'chart-lib').preload).toBe(true);
    expect(record(published, 'tslib')).not.toHaveProperty('preload');
  });

  // A package built in two bundles is still one record; its map covers what both bundles emitted.
  // build: 'separate' gives each entry point a bundle of its own.
  it('lists the chunks of both bundles on a package split across them', async () => {
    const config = makeConfig();
    config.shared['chart-lib']!.build = 'separate';
    const adapter = bundlerAdapter();
    setBuildAdapter(adapter);

    await buildForFederation(config, makeFedOptions(), BARE_IMPORTS);
    const published = readPublished();

    // A bundle per chart-lib entry point, the combined one, the mapping and the exposed modules.
    expect(new Set(adapter.calls.setup.map(s => s.name)).size).toBe(5);
    expect(published.shared.filter(s => s.packageName === 'chart-lib')).toHaveLength(1);
    expect(record(published, 'chart-lib').chunks).toEqual(
      Object.fromEntries([
        row('chart-core', true),
        row('chart-deep', true),
        row('extras-core', true),
        row('chart-lazy', false),
        row('chart-deep-lazy', false),
      ])
    );
  });

  // The whole wire format a runtime reads: shared packages, a mapping, exposed modules and split
  // chunks, written out by hand (no snapshot file) so a format change shows up as an edit to this
  // row. Chunk and entry names are content hashes, so they only move when the fixture's bytes do.
  it('writes remoteEntry.json', async () => {
    const { published } = await build();

    expect(published).toEqual({
      $version: 'v5',
      name: 'mfe',
      exposes: [
        {
          key: './Home',
          outFileName: 'Home.fDFvGlBAlH.js',
          chunks: {
            '@nf-internal/chunk-E4LY4AS4': { file: 'chunk-E4LY4AS4.js', initial: true },
            '@nf-internal/chunk-O4YEPRQO': { file: 'chunk-O4YEPRQO.js', initial: true },
            '@nf-internal/chunk-MV6JVKWS': { file: 'chunk-MV6JVKWS.js' },
          },
        },
        {
          key: './Cart',
          outFileName: 'Cart.mdbJfupSpW.js',
          chunks: {
            '@nf-internal/chunk-O4YEPRQO': { file: 'chunk-O4YEPRQO.js', initial: true },
            '@nf-internal/chunk-U2RE6XH5': { file: 'chunk-U2RE6XH5.js', initial: true },
          },
        },
      ],
      shared: [
        {
          packageName: 'chart-lib',
          entries: {
            'chart-lib': 'chart_lib.v4lmJQaLRT.js',
            'chart-lib/extras': 'chart_lib_extras.1EbMVlnLBX.js',
          },
          chunks: {
            '@nf-internal/chunk-3KTDL4MO': { file: 'chunk-3KTDL4MO.js', initial: true },
            '@nf-internal/chunk-AR7ZSCZJ': { file: 'chunk-AR7ZSCZJ.js', initial: true },
            '@nf-internal/chunk-E4TBSRPU': { file: 'chunk-E4TBSRPU.js' },
            '@nf-internal/chunk-OCDHTTJP': { file: 'chunk-OCDHTTJP.js' },
            '@nf-internal/chunk-SDY535X5': { file: 'chunk-SDY535X5.js', initial: true },
          },
          preload: true,
          requiredVersion: '^1.0.0',
          singleton: true,
          strictVersion: true,
          version: '1.0.0',
        },
        {
          packageName: 'tslib',
          entries: { tslib: 'tslib.A6K4Jc0jY_.js' },
          chunks: {
            '@nf-internal/chunk-3JS3MFFU': { file: 'chunk-3JS3MFFU.js', initial: true },
            '@nf-internal/chunk-U2RE6XH5': { file: 'chunk-U2RE6XH5.js', initial: true },
          },
          requiredVersion: '^1.0.0',
          singleton: true,
          strictVersion: true,
          version: '1.0.0',
        },
        {
          packageName: 'tiny-lib',
          entries: { 'tiny-lib': 'tiny_lib.QshXFIwIMs.js' },
          requiredVersion: '^1.0.0',
          singleton: true,
          strictVersion: true,
          version: '1.0.0',
        },
        {
          packageName: 'my-lib',
          entries: { 'my-lib': 'my_lib.yw_W0WFuVG.js' },
          chunks: {
            '@nf-internal/chunk-4A5BQSGU': { file: 'chunk-4A5BQSGU.js', initial: true },
          },
          requiredVersion: '',
          singleton: true,
          strictVersion: false,
          version: '',
        },
      ],
    });
  });

  // A cache hit skips the adapter for shared bundles, so everything published about them comes from
  // the cache entry and the files it copies back.
  it('publishes the same remoteEntry.json from a warm shared cache', async () => {
    const cold = await build(makeFedOptions());
    fs.rmSync(dist, { recursive: true });
    fs.mkdirSync(dist);

    const warm = await build(makeFedOptions());

    expect(warm.adapter.calls.setup.map(s => s.name)).not.toContain('browser-shared');
    expect(warm.published).toEqual(cold.published);
  });

  // Layout 2 cached a bundle name on every record and a chunk list per bundle. Under the same minor
  // such an entry must be purged, never replayed onto the wire.
  it('publishes the same remoteEntry.json after a cache layout purge', async () => {
    const cold = await build(makeFedOptions());
    const cache = path.join(workspaceRoot, '.cache');
    for (const file of fs.readdirSync(cache).filter(f => f.endsWith('.meta.json'))) {
      const meta = JSON.parse(fs.readFileSync(path.join(cache, file), 'utf-8'));
      meta.shared = meta.shared.map((e: object) => ({ ...e, bundle: 'browser-shared' }));
      meta.chunks = { 'browser-shared': ['chunk-STALE.js'] };
      fs.writeFileSync(path.join(cache, file), JSON.stringify(meta));
    }
    const stampFile = path.join(cache, '.nf-cache.json');
    const stamp = JSON.parse(fs.readFileSync(stampFile, 'utf-8'));
    fs.writeFileSync(stampFile, JSON.stringify({ ...stamp, layout: 2 }));
    fs.rmSync(dist, { recursive: true });
    fs.mkdirSync(dist);

    const purged = await build(makeFedOptions());

    expect(purged.adapter.calls.setup.map(s => s.name)).toContain('browser-shared');
    expect(purged.published).toEqual(cold.published);
  });

  // A watch rebuild re-runs the exposed and mapping bundles and keeps the shared ones.
  it('publishes the same remoteEntry.json after a watch rebuild', async () => {
    const fedOptions = makeFedOptions();
    const fresh = await build(fedOptions);

    await rebuildForFederation(makeConfig(), fedOptions, BARE_IMPORTS, [sourceOf('src/home.ts')]);

    expect(readPublished()).toEqual(fresh.published);
  });

  // dev, outputPath, the cache and the notifications endpoint are run facts that never change
  // what is published: same keys, versions and flags, same bundle per entry point, same bare imports
  // per bundle. File names (hashed entries and chunks), the dev fields of records and the endpoint
  // itself may differ, so the projection leaves them out.
  //
  // Every leg below already builds in a cache folder of its own, so the cache needs no leg here;
  // that a supplied cache is used is pinned in normalize-options.spec.ts and
  // federation-builder-init.spec.ts.
  describe('run facts that leave the published selection alone', () => {
    const projection = (info: FederationInfo, adapter: ReturnType<typeof bundlerAdapter>) => ({
      shared: info.shared
        .map(s => {
          const { packageName, version, requiredVersion, singleton, strictVersion } = s;
          const keys = Object.keys((s as DenseSharedInfo).entries).sort();
          return { packageName, version, requiredVersion, singleton, strictVersion, keys };
        })
        .sort((a, b) => a.packageName.localeCompare(b.packageName)),
      exposes: info.exposes.map(e => e.key).sort(),
      bundles: adapter.calls.setup
        .map(({ name, options }) => ({
          name,
          entryPoints: options.entryPoints.map(e => e.fileName).sort(),
          bareImports: [...options.bareImports].sort(),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    });

    // Each build is cold in its own cache folder: a warm hit skips setup, which would hide the
    // bundle assignment the projection reads.
    let legs = 0;
    async function buildLeg(overrides: Partial<NormalizedFederationOptions>) {
      const federationCache = {
        ...createFederationCache(path.join(workspaceRoot, `.cache-${legs++}`)),
        ...typescriptInstances(nodeIo),
      };
      const fedOptions = { ...makeFedOptions(), federationCache, ...overrides };
      const out = path.join(workspaceRoot, fedOptions.outputPath);
      fs.mkdirSync(out, { recursive: true });
      const adapter = bundlerAdapter();
      setBuildAdapter(adapter);
      await buildForFederation(makeConfig(), fedOptions, BARE_IMPORTS);
      const published = JSON.parse(
        fs.readFileSync(path.join(out, 'remoteEntry.json'), 'utf-8')
      ) as FederationInfo;
      return projection(published, adapter);
    }

    // The endpoint is only read on a dev build, so its leg is compared against a dev baseline.
    it.each<[string, Partial<NormalizedFederationOptions>, Partial<NormalizedFederationOptions>]>([
      ['a dev build', { dev: false }, { dev: true }],
      ['another outputPath', { dev: false }, { dev: false, outputPath: 'dist-b' }],
      [
        'a notifications endpoint',
        { dev: true },
        { dev: true, buildNotificationsEndpoint: '/nf:events' },
      ],
    ])('publishes the same selection for %s', async (_, baseline, leg) => {
      expect(await buildLeg(leg)).toEqual(await buildLeg(baseline));
    });
  });

  // The output check must see the owner maps: chart-lazy is named by chart-lib's map alone, so a
  // check run on the info before the maps are added would only warn about it.
  it('fails the build when a chunk an owner map lists is gone from the output folder', async () => {
    const adapter = bundlerAdapter();
    const buildBundle = adapter.build.bind(adapter);
    let deleted: string | undefined;
    // Shared bundles are built first; a later bundle deletes chart-lazy after core renamed it.
    adapter.build = async (name, opts) => {
      const renamed = fs
        .readdirSync(dist)
        .find(
          file =>
            file !== 'chunk-LAZYAAAA.js' &&
            fs.readFileSync(path.join(dist, file), 'utf-8').includes('/* chart-lazy */')
        );
      if (renamed) {
        fs.rmSync(path.join(dist, renamed));
        deleted = renamed;
      }
      return buildBundle(name, opts);
    };
    setBuildAdapter(adapter);

    const error = await buildForFederation(makeConfig(), makeFedOptions(), BARE_IMPORTS).catch(
      (e: Error) => e
    );

    expect(deleted).toMatch(/^chunk-\w+\.js$/);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(`remoteEntry.json names '${deleted}'`);
  });

  // Every reader takes the configured prefix. One reader left on the default would leave
  // `@nf-internal` in a file or break the strict bare-import check.
  it('publishes the same chunks under the configured import prefix, and @nf-internal nowhere', async () => {
    const defaults = await build(makeFedOptions());
    fs.rmSync(dist, { recursive: true });
    fs.mkdirSync(dist);

    const custom = await build(makeFedOptions(), {
      ...makeConfig(),
      chunkNames: { importPrefix: '@acme-chunks', filePrefix: 'chunk-' },
    });

    for (const file of fs.readdirSync(dist)) {
      expect(fs.readFileSync(path.join(dist, file), 'utf-8'), file).not.toContain('@nf-internal');
    }
    const home = custom.published.exposes.find(e => e.key === './Home')!.outFileName;
    expect(fs.readFileSync(path.join(dist, home), 'utf-8')).toContain('@acme-chunks/chunk-');
    // Entry names follow their bytes, which hold the prefix, so only the shape is compared.
    const chunkKeys = (info: FederationInfo) =>
      [...info.exposes, ...(info.shared as DenseSharedInfo[])].map(owner =>
        Object.keys(owner.chunks ?? {})
      );
    const customKeys = chunkKeys(custom.published);
    expect(customKeys.map(keys => keys.length)).toEqual(
      chunkKeys(defaults.published).map(keys => keys.length)
    );
    expect(customKeys.flat().every(key => key.startsWith('@acme-chunks/chunk-'))).toBe(true);
  });

  // Every chunk file, shared and exposed, takes the prefix, and so does every import of it.
  it('names every chunk after the configured file prefix', async () => {
    const { published } = await build(makeFedOptions(), {
      ...makeConfig(),
      chunkNames: { importPrefix: '@nf-internal', filePrefix: 'c.' },
    });

    const rows = [...published.exposes, ...(published.shared as DenseSharedInfo[])].flatMap(owner =>
      Object.entries(owner.chunks ?? {})
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const [key, { file }] of rows) {
      expect(file).toMatch(/^c\.[A-Z2-7]{8}\.js$/);
      expect(key).toBe(toChunkImport(file));
      expect(fs.existsSync(path.join(dist, file))).toBe(true);
    }
    expect(fs.readdirSync(dist).filter(file => file.startsWith('chunk-'))).toEqual([]);
  });

  it('returns what it publishes', async () => {
    const { returned, published } = await build();

    expect(JSON.parse(JSON.stringify({ $version: 'v5', ...returned }))).toEqual(published);
  });
});
