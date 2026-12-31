import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered, type FlatEntry } from '../../config/__test-helpers__/shared-packages.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { SharedInfo, FederationInfo } from '../../domain/core/federation-info.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
import { toPosix } from '../../utils/path-patterns.js';
import { createFederationCache } from '../cache/federation-cache.js';
import {
  createFakeBuildAdapter,
  type FakeBuildAdapter,
} from './__test-helpers__/fake-build-adapter.js';
import { buildForFederation } from './build-for-federation.js';
import { rebuildForFederation } from './rebuild-for-federation.js';
import { standInAnalyzer } from '../../config/__test-helpers__/stand-in-analyzer.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

// The real build path, unmocked from the plan to remoteEntry.json on disk: only the bundler is
// faked. It writes what esbuild would, relative `./chunk-*.js` imports between its own files, and
// core does the rest (renaming chunks by content, the records, and under
// chunkFiles.relative: false rewriting chunk imports to bare stems).
//
// Every chunk list below is written by hand from the import graph of the fixture, never by lexing
// the output: a lexer-based oracle would repeat the implementation's walk and share its mistakes.
// Chunks core renames by content are looked up by a marker comment in their bytes. The specs on
// chunk imports on disk match quoted specifiers, a membership check, not a closure.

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
  // Pooled with tslib, so it reaches the pool's copy of common relatively.
  [TINY]: `/* tiny */ import './chunk-COMMONAA.js';`,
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
    'styles.css.map': '{}',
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
  build: 'package' as const,
  custom: { file: entryPoint, esm: true },
  ...overrides,
});

// Pooled, so one bundle builds two packages and code they both import is split out once.
const VENDOR = { build: 'pool', pool: 'vendor' } as const;

function makeConfig() {
  const { custom: _custom, ...chart } = shared('', {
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
      tslib: shared(TSLIB, VENDOR),
      'tiny-lib': shared(TINY, VENDOR),
    }),
    sharedMappings: mappingPackages({ 'my-lib': MY_LIB }, { 'my-lib': { version: '1.0.0' } }),
    externals: [],
    platform: 'browser',
    chunkFiles: { prefix: 'chunk-', relative: true },
    features: {
      integrityHashes: false,
      // Fails the build on any bare import remoteEntry.json does not declare.
      strictImports: true,
    },
  };
  return config;
}

function makeFedOptions(adapter = bundlerAdapter()): BuildContext & { adapter: FakeBuildAdapter } {
  return {
    workspaceRoot,
    outputPath: 'dist',
    federationConfig: 'federation.config.js',
    entryPoints: [],
    federationCache: {
      ...createFederationCache(path.join(workspaceRoot, '.cache')),
      analyzer: standInAnalyzer(nodeIo),
    },
    adapter,
  };
}

const BARE_IMPORTS = ['chart-lib', 'chart-lib/extras', 'tslib', 'tiny-lib'];

const readPublished = () =>
  JSON.parse(fs.readFileSync(path.join(dist, 'remoteEntry.json'), 'utf-8')) as FederationInfo;

async function build(fedOptions = makeFedOptions(), config = makeConfig()) {
  const returned = await buildForFederation(config, fedOptions, BARE_IMPORTS);
  return { returned, published: readPublished(), adapter: fedOptions.adapter };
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

const exposedChunks = (info: FederationInfo) => info.chunks?.['exposed']?.exposes ?? {};

// The files of the chunks carrying these markers, as remoteEntry.json orders them.
const filesWith = (...markers: string[]) => markers.map(fileWith).sort();

const CHUNK_MARKERS = [
  'chart-core',
  'chart-deep',
  'chart-deep-lazy',
  'chart-lazy',
  'extras-core',
  'tslib-core',
  'common',
  'my-lib-core',
  'home-core',
  'exposed-shared',
  'home-route',
];

const bareConfig = () => {
  const config = makeConfig();
  config.chunkFiles = { ...config.chunkFiles, relative: false };
  return config;
};

const stemOf = (file: string) => file.replace(/\.m?js$/, '');

// Every owner that is preloaded, with the files it starts from and the chunks listed for it.
const ownersOf = (info: FederationInfo) => [
  ...info.exposes.map(e => ({
    roots: [e.outFileName],
    eager: exposedChunks(info)[e.key] ?? [],
  })),
  ...info.shared
    .filter(s => s.preload)
    .map(s => ({
      roots: Object.values(s.entries),
      eager: rowOf(info, s.packageName)?.eager ?? [],
    })),
];

const rowOf = ({ chunks = {} }: FederationInfo, packageName: string) =>
  Object.values(chunks).find(row => row.packages?.includes(packageName));

const preloading = (...names: string[]) => {
  const config = makeConfig();
  const packages = { ...config.shared, ...config.sharedMappings };
  for (const name of names) packages[name]!.preload = true;
  return config;
};

const record = (info: FederationInfo, packageName: string) =>
  info.shared.find(s => s.packageName === packageName) as SharedInfo;

// The whole wire format a runtime reads: shared packages, a mapping, exposed modules and split
// chunks, written out by hand (no snapshot file) so a format change shows up as an edit to this
// row. Chunk and entry names are content hashes, so they only move when the fixture's bytes do.
const remoteEntry = (platform: 'browser' | 'node' = 'browser'): FederationInfo => ({
  $version: 'v5',
  name: 'mfe',
  exposes: [
    {
      key: './Home',
      outFileName: 'Home.kr9uwudepm.js',
    },
    {
      key: './Cart',
      outFileName: 'Cart.Cm_8wSwFKe.js',
    },
  ],
  chunks: {
    [sharedBundleOf('chart-lib', { build: 'package' }, platform)]: {
      packages: ['chart-lib'],
      eager: ['chunk-73TKEKZO.js', 'chunk-DDRR2KHV.js', 'chunk-SDY535X5.js'],
    },
    exposed: {
      exposes: {
        './Home': ['chunk-E4LY4AS4.js', 'chunk-O4YEPRQO.js'],
        './Cart': ['chunk-O4YEPRQO.js', 'chunk-U2RE6XH5.js'],
      },
    },
  },
  shared: [
    {
      packageName: 'chart-lib',
      entries: {
        'chart-lib': 'chart_lib.HD9Fz5DZUu.js',
        'chart-lib/extras': 'chart_lib_extras.m_i1nERkcp.js',
      },
      preload: true,
      requiredVersion: '^1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
    },
    {
      packageName: 'tslib',
      entries: { tslib: 'tslib.VTI-7ZJCZi.js' },
      pool: 'vendor',
      requiredVersion: '^1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
    },
    {
      packageName: 'tiny-lib',
      entries: { 'tiny-lib': 'tiny_lib.mbu0Y1MMT1.js' },
      pool: 'vendor',
      requiredVersion: '^1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
    },
    {
      packageName: 'my-lib',
      entries: { 'my-lib': 'my_lib.nHg2DaVl8e.js' },
      requiredVersion: '~1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
    },
  ],
});

// Dev entry names hash the config instead of the bytes, and dev records name their source. The
// fixture's mapping path is relative, so the config hash moves with the cwd: only the shape of a
// shared dev name is pinned.
function devRemoteEntry(): FederationInfo {
  const info = remoteEntry();
  const devName = (stem: string) =>
    expect.stringMatching(new RegExp(`^${stem}\\.[\\w-]{10}-dev\\.js$`)) as unknown as string;
  const devNames: Record<string, string> = {
    'chart_lib.HD9Fz5DZUu.js': devName('chart_lib'),
    'chart_lib_extras.m_i1nERkcp.js': devName('chart_lib_extras'),
    'tslib.VTI-7ZJCZi.js': devName('tslib'),
    'tiny_lib.mbu0Y1MMT1.js': devName('tiny_lib'),
    'my_lib.nHg2DaVl8e.js': 'my_lib.js',
  };
  for (const record of info.shared) {
    for (const key of Object.keys(record.entries)) {
      record.entries[key] = devNames[record.entries[key]!]!;
    }
  }
  info.shared[3]!.dev = { entryPoint: MY_LIB };
  const [home, cart] = info.exposes;
  info.exposes = [
    { ...home!, outFileName: 'Home.js', dev: { entryPoint: toPosix(sourceOf('src/home.ts')) } },
    { ...cart!, outFileName: 'Cart.js', dev: { entryPoint: toPosix(sourceOf('src/cart.ts')) } },
  ];
  return info;
}

// chunk-U2RE6XH5.js, which the pool and the exposed modules both have, is in no `other`.
const hashedChunks = (): FederationInfo['chunks'] => {
  const { chunks = {} } = remoteEntry();
  const chart = sharedBundleOf('chart-lib', { build: 'package' }, 'browser');
  return {
    ...chunks,
    [chart]: { ...chunks[chart], other: ['chunk-E4TBSRPU.js', 'chunk-OCDHTTJP.js'] },
    [sharedBundleOf('tslib', VENDOR, 'browser')]: {
      packages: ['tslib', 'tiny-lib'],
      other: ['chunk-3JS3MFFU.js'],
    },
    [mappingBundleOf('my-lib')]: { packages: ['my-lib'], other: ['chunk-4A5BQSGU.js'] },
  };
};

const INTEGRITY = {
  'chart_lib.HD9Fz5DZUu.js':
    'sha384-Xq6QdzCdUO0VKWGabdOUd4gBRI7vesr8D8s13Oty/ph1Hd5Tji5blx3yjSDqE1Zy',
  'chunk-73TKEKZO.js': 'sha384-oudhySpO9deQ9dQ4Aq2wmVBenfSAbKn2EuAON8IyY4dax1HI3xXgPZOEBlxAw+jk',
  'chunk-DDRR2KHV.js': 'sha384-ozS8rfn73PrxQCRHa8F/oi6OT9STWFAa11PrG7tRfNHWeuig5FhbQGZUKCG1EKEX',
  'chunk-E4TBSRPU.js': 'sha384-SS+DbrPsUUuMPCt1SY9nSePNtw5DJaxw+zKWSL7+WMFh7lrzcA3XgbmuNif5KXCF',
  'chunk-OCDHTTJP.js': 'sha384-H9OvcTGAgG0f7lehF9YKojhgP97SfdDWyHLVChK0b2yP/vgB77SYtVXUoAuF3Tyx',
  'chart_lib_extras.m_i1nERkcp.js':
    'sha384-rsh7i9X+S1CxhhRsnKjPHOOGiWXNuqnHk1f5nZHiQXndTuO7yWMUIW08RqnS7KSK',
  'chunk-SDY535X5.js': 'sha384-lNqgWE16OQoJQ0+jQ3wTkiYU6nAkNKOf/SI13d/PFhxnsOIb1OCMRhyQRDBLZxAr',
  'tiny_lib.mbu0Y1MMT1.js':
    'sha384-0XaMpe/IwMV9DIBXCaMkbEkBaRSuuniw3kRWJjsbl3M1jtTckj6OJ7U3wNSM02rw',
  'tslib.VTI-7ZJCZi.js': 'sha384-nAV6cZsOnF48Lw4orKaTDXPB0a2AnP5uZiHTUkgUiaPjfbx5q/gywJCdfxzqU5Ae',
  'chunk-3JS3MFFU.js': 'sha384-sc8y24fCiu4fnONE3Rz02BbiLVURCJ/caUVLYy0PAQ5Bu6JcWgddG3Mcwt8LCYtn',
  'chunk-U2RE6XH5.js': 'sha384-Lpn+wlPWMcAjfu38mYrhL/1eAdpnSJTcmRO/KmAaQ9uHySnzNe1vWSLy0DHEWZj6',
  'my_lib.nHg2DaVl8e.js': 'sha384-AktCv3ev+9rw7b36uTwyAKEMH1INP6IcgToANocFyQMAAmXuNsyZCm7Vq3viqw1e',
  'chunk-4A5BQSGU.js': 'sha384-AA87HvSAfgKzBGcvgjv+p2Q5C0jZXBgn6LfJ8zeOXhCLtMLaeVppxFtRoZ5mO5B1',
  'Cart.Cm_8wSwFKe.js': 'sha384-m4SdlHmmb3iPvGX51bzXFddp/kBr/R3lakOV7tilCxn4+ebGu/qcNwpJfxxzkSwO',
  'Home.kr9uwudepm.js': 'sha384-WmeWP7OGekR+1I2f8PTgjIRDvUVjIuspzIqI26MbeDF6szXjZPpkoU5XUJpj5f65',
  'chunk-O4YEPRQO.js': 'sha384-4ShBMVZ1uN5ZgZUhSHGCBCAC/5cO+5k5CbEGGlyS8kftBLPY5zUura9xVvy8TM1i',
  'chunk-E4LY4AS4.js': 'sha384-gH74lFi28ZWUFBh1YOL5ATR0z7NmetR6EUEc7n9094/NYoZbWbtifQ/ZZ1Q8O0M8',
  'chunk-MV6JVKWS.js': 'sha384-U9dFhHX6hQxTD3yc5dH6Lm6l2xHUDGstcbmaVwEwgyoIPp2dW6AkXGKqylLsIMn1',
};

const readImportMap = () =>
  JSON.parse(fs.readFileSync(path.join(dist, 'importmap.json'), 'utf-8')) as {
    imports: Record<string, string>;
    integrity?: Record<string, string>;
  };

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

  // Chunks are renamed by content, and every import of one follows, relatively.
  it('lists the chunks of each exposed module', async () => {
    const { published } = await build();

    const home = published.exposes.find(e => e.key === './Home')!.outFileName;
    expect(fs.readFileSync(path.join(dist, home), 'utf-8')).toContain(
      `'./${fileWith('home-core')}'`
    );
    expect(exposedChunks(published)).toEqual({
      './Home': filesWith('home-core', 'exposed-shared'),
      './Cart': filesWith('exposed-shared', 'common'),
    });
    expect(fileWith('home-core')).not.toBe('chunk-HOMEAAAA.js');
  });

  // chart-lib/extras is a second entry, so the list is the union of both entries' static closures;
  // a chunk only an import() reaches, directly or from inside another chunk, is in no list.
  it('lists the chunks each shared record needs for all of its entries', async () => {
    const { published } = await build();

    expect(rowOf(published, 'chart-lib')!.eager).toEqual(
      filesWith('chart-core', 'chart-deep', 'extras-core')
    );
  });

  it('lists the chunks of a mapping with preload', async () => {
    const { published } = await build(makeFedOptions(), preloading('my-lib'));

    expect(rowOf(published, 'my-lib')!.eager).toEqual(filesWith('my-lib-core'));
  });

  it('lists a chunk an exposed module and a shared record both reach in both lists', async () => {
    const { published } = await build(makeFedOptions(), preloading('tslib'));
    const common = fileWith('common');

    expect(rowOf(published, 'tslib')!.eager).toContain(common);
    expect(exposedChunks(published)['./Cart']).toContain(common);
  });

  // tslib-core is the chunk of a pool member without preload.
  it('lists only the chunks its packages with preload need', async () => {
    const { published } = await build(makeFedOptions(), preloading('tiny-lib'));

    expect(rowOf(published, 'tiny-lib')).toEqual({
      packages: ['tslib', 'tiny-lib'],
      eager: filesWith('common'),
    });
  });

  // One pool bundle builds both packages, so both import the one copy of common relatively.
  it('lets the members of a pool reach one pool chunk relatively', async () => {
    const { published } = await build();
    const common = fileWith('common');

    for (const name of ['tslib', 'tiny-lib']) {
      const { entries } = record(published, name);
      const entry = fs.readFileSync(path.join(dist, entries[name]!), 'utf-8');
      expect(entry, name).toContain(`'./${common}'`);
    }
  });

  it('publishes no chunks when no bundle splits', async () => {
    const { published } = await build(makeFedOptions(createFakeBuildAdapter({ io: nodeIo })));

    expect(published.shared).not.toEqual([]);
    expect(published).not.toHaveProperty('chunks');
  });

  // Orchestrator 4.12 looks up a record's `bundle` in `chunks` and crashes on a row.
  it('publishes no bundle and no chunk record', async () => {
    const { published } = await build();

    expect(published).not.toHaveProperty('chunkImports');
    for (const shared of published.shared) {
      expect(shared).not.toHaveProperty('chunks');
      expect(shared).not.toHaveProperty('bundle');
      expect(shared).not.toHaveProperty('outFileName');
    }
  });

  it('publishes preload only on the packages configured with it', async () => {
    const { published } = await build();

    expect(record(published, 'chart-lib').preload).toBe(true);
    expect(record(published, 'tslib')).not.toHaveProperty('preload');
  });

  it.each<
    [
      string,
      { dev?: boolean },
      (config: NormalizedFederationConfig) => NormalizedFederationConfig,
      () => FederationInfo,
    ]
  >([
    ['a production build', {}, c => c, remoteEntry],
    ['a dev build', { dev: true }, c => c, devRemoteEntry],
    [
      'integrity hashes',
      {},
      c => ({ ...c, features: { ...c.features, integrityHashes: true } }),
      () => ({ ...remoteEntry(), integrity: INTEGRITY, chunks: hashedChunks() }),
    ],
    // Every shared bundle is renamed for node.
    ['a node config', {}, c => ({ ...c, platform: 'node' as const }), () => remoteEntry('node')],
  ])(
    'writes remoteEntry.json and the import map for %s',
    async (_, options, configure, expected) => {
      const { published } = await build(
        { ...makeFedOptions(), ...options },
        configure(makeConfig())
      );

      expect(published).toEqual(expected());
      // The import map lists exactly the published entries, each specifier once, each url
      // relative to the import map (core#310); a relative chunk import needs no row.
      const entries = published.shared.flatMap(r =>
        Object.entries(r.entries).map(([specifier, file]) => [specifier, `./${file}`])
      );
      const specifiers = entries.map(([specifier]) => specifier);
      expect(new Set(specifiers).size).toBe(specifiers.length);
      expect(readImportMap().imports).toEqual(Object.fromEntries(entries));
    }
  );

  // The browser checks a relatively imported chunk against the import map's integrity too, and a
  // warm build copies the shared chunks from the cache: both builds must cover every chunk.
  it('writes integrity for every chunk into importmap.json, cold and warm', async () => {
    const options = () => ({ ...makeFedOptions() });
    const config = () => ({
      ...makeConfig(),
      features: { ...makeConfig().features, integrityHashes: true },
    });
    const cold = await build(options(), config());
    fs.rmSync(dist, { recursive: true });
    fs.mkdirSync(dist);
    const warm = await build(options(), config());

    expect(warm.adapter.calls.setup.map(s => s.name)).not.toContain(
      sharedBundleOf('vendor', { build: 'pool', pool: 'vendor' }, 'browser')
    );
    for (const { published } of [cold, warm]) {
      const { integrity } = readImportMap();
      for (const file of filesWith(...CHUNK_MARKERS)) {
        expect(published.integrity![file], file).toMatch(/^sha384-/);
        expect(integrity![`./${file}`], file).toBe(published.integrity![file]);
      }
    }
  });

  // A cache hit skips the adapter for shared bundles, so everything published about them comes from
  // the cache entry and the files it copies back.
  // Mapping bundles are uncached, so only they are set up again. Under chunkFiles.relative: false
  // the cached bundles carry bare chunk imports, and the hit must list them the same way.
  it.each([false, true])(
    'hits every shared bundle on a second build of an unchanged config and writes the same files (relative %s)',
    async relative => {
      const config = () => (relative ? makeConfig() : bareConfig());
      const cold = await build(makeFedOptions(), config());
      const coldMap = readImportMap();
      fs.rmSync(dist, { recursive: true });
      fs.mkdirSync(dist);

      const warm = await build(makeFedOptions(), config());

      expect(warm.adapter.calls.setup.map(s => s.name)).toEqual([
        mappingBundleOf('my-lib'),
        'exposed',
      ]);
      expect(warm.published).toEqual(cold.published);
      expect('chunkImports' in warm.published).toBe(!relative);
      expect(readImportMap()).toEqual(coldMap);
    }
  );

  // singleton never reaches the bytes, so the edit hits, and the record still takes the new value.
  it('hits after a singleton edit and publishes the new singleton', async () => {
    await build(makeFedOptions());
    const config = makeConfig();
    config.shared['tslib'] = { ...config.shared['tslib']!, singleton: false };

    const warm = await build(makeFedOptions(), config);

    expect(warm.adapter.calls.setup.map(s => s.name)).toEqual([
      mappingBundleOf('my-lib'),
      'exposed',
    ]);
    expect(record(warm.published, 'tslib').singleton).toBe(false);
  });

  // The adapter sees flat entry points: a pool holding a custom entry before an npm package with a
  // secondary hands over all three, whatever order core walks them in.
  it('hands setup every entry point of a pool', async () => {
    const config = makeConfig();
    const { 'chart-lib': chart, tslib } = config.shared;
    const { adapter } = await build(makeFedOptions(), {
      ...config,
      shared: { tslib: tslib!, 'chart-lib': { ...chart!, ...VENDOR } },
    });

    const fileNames = Object.fromEntries(
      adapter.calls.setup.map(s => [s.name, s.options.entryPoints.map(ep => ep.fileName).sort()])
    );
    expect(fileNames).toEqual({
      [sharedBundleOf('vendor', { build: 'pool', pool: 'vendor' }, 'browser')]: [
        TSLIB,
        chartFile('extras.js'),
        chartFile('index.js'),
      ].sort(),
      [mappingBundleOf('my-lib')]: [MY_LIB],
      exposed: [sourceOf('src/cart.ts'), sourceOf('src/home.ts')],
    });
  });

  // An older layout may lack what a hit needs, here the entry files, so its entries must be
  // purged, never read, also under the same minor.
  it('publishes the same remoteEntry.json after a cache layout purge', async () => {
    const cold = await build(makeFedOptions());
    const cache = path.join(workspaceRoot, '.cache');
    for (const file of fs.readdirSync(cache).filter(f => f.endsWith('.meta.json'))) {
      const { entries: _entries, ...meta } = JSON.parse(
        fs.readFileSync(path.join(cache, file), 'utf-8')
      );
      fs.writeFileSync(path.join(cache, file), JSON.stringify({ ...meta, shared: [] }));
    }
    const stampFile = path.join(cache, '.nf-cache.json');
    const stamp = JSON.parse(fs.readFileSync(stampFile, 'utf-8'));
    fs.writeFileSync(stampFile, JSON.stringify({ ...stamp, layout: 4 }));
    fs.rmSync(dist, { recursive: true });
    fs.mkdirSync(dist);

    const purged = await build(makeFedOptions());

    expect(purged.adapter.calls.setup.map(s => s.name)).toContain(
      sharedBundleOf('vendor', { build: 'pool', pool: 'vendor' }, 'browser')
    );
    expect(purged.published).toEqual(cold.published);
  });

  // A watch rebuild re-runs the exposed and mapping bundles and keeps the shared ones, in a
  // production and a dev build.
  it.each([
    [true, false],
    [false, false],
    [false, true],
  ])(
    'publishes the same remoteEntry.json after a watch rebuild (relative %s, dev %s)',
    async (relative, dev) => {
      const config = () => (relative ? makeConfig() : bareConfig());
      const fedOptions = { ...makeFedOptions(), dev };
      const fresh = await build(fedOptions, config());

      await rebuildForFederation(config(), fedOptions, BARE_IMPORTS, [sourceOf('src/home.ts')]);

      expect(readPublished()).toEqual(fresh.published);
      expect('chunkImports' in fresh.published).toBe(!relative);
    }
  );

  // Under chunkFiles.relative: false a chunk stem is an import map key; one an external takes too
  // fails the full build. Chunk names are content hashes, so a first build tells the stem.
  it('fails the build when a bare chunk name equals an external', async () => {
    await build(makeFedOptions(), bareConfig());
    const stem = stemOf(fileWith('home-core'));

    const clashing = bareConfig();
    clashing.externals = [...clashing.externals, stem];
    await expect(build(makeFedOptions(), clashing)).rejects.toThrow(
      `is imported as '${stem}', which is also a shared, mapped or external name`
    );
  });

  // A bundler drops an unused helper with its import(), but still emits the target and what that
  // shares with others: chunks no module reaches, importing each other by bare name.
  it('resolves the bare imports between chunks no module reaches', async () => {
    const adapter = bundlerAdapter();
    const buildBundle = adapter.build.bind(adapter);
    adapter.build = async (name, opts) => {
      const result = await buildBundle(name, opts);
      if (name !== 'exposed') return result;
      const unused = {
        'chunk-UNUSEDAA.js': `/* unused */ import './chunk-UNUSEDBB.js';`,
        'chunk-UNUSEDBB.js': `/* unused-shared */ export {};`,
      };
      const outputs = Object.entries(unused).map(([file, code]) => {
        fs.writeFileSync(path.join(dist, file), code);
        return { fileName: path.join(dist, file), kind: 'chunk' as const };
      });
      return { ...result, outputs: [...result.outputs, ...outputs] };
    };

    const { published } = await build(makeFedOptions(adapter), bareConfig());

    expect(Object.values(published.chunkImports!)).toEqual(
      filesWith(...CHUNK_MARKERS, 'unused', 'unused-shared')
    );
  });

  // The adapter must return every chunk it wrote; one it leaves out is no published file, so the
  // relative import of it fails the full build, whatever strictImports says.
  it.each([true, false])(
    'fails the build when the adapter does not return a chunk it wrote (strictImports %s)',
    async strictImports => {
      const adapter = bundlerAdapter();
      const buildBundle = adapter.build.bind(adapter);
      adapter.build = async (name, opts) => {
        const result = await buildBundle(name, opts);
        const outputs = result.outputs.filter(o => !o.fileName.endsWith('chunk-ROUTEAAA.js'));
        return { ...result, outputs };
      };
      const config = makeConfig();
      config.features.strictImports = strictImports;

      await expect(
        buildForFederation(config, makeFedOptions(adapter), BARE_IMPORTS)
      ).rejects.toThrow('relative import(s) name no published file');
    }
  );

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
          const keys = Object.keys(s.entries).sort();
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
    async function buildLeg(overrides: Partial<BuildContext>) {
      const federationCache = {
        ...createFederationCache(path.join(workspaceRoot, `.cache-${legs++}`)),
        analyzer: standInAnalyzer(nodeIo),
      };
      const adapter = bundlerAdapter();
      const fedOptions = { ...makeFedOptions(adapter), federationCache, ...overrides };
      const out = path.join(workspaceRoot, fedOptions.outputPath);
      fs.mkdirSync(out, { recursive: true });
      await buildForFederation(makeConfig(), fedOptions, BARE_IMPORTS);
      const published = JSON.parse(
        fs.readFileSync(path.join(out, 'remoteEntry.json'), 'utf-8')
      ) as FederationInfo;
      return projection(published, adapter);
    }

    // The endpoint is only read on a dev build, so its leg is compared against a dev baseline.
    it.each<[string, Partial<BuildContext>, Partial<BuildContext>]>([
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

  it('fails the build when a lazy chunk is gone from the output folder', async () => {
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

    const error = await buildForFederation(
      makeConfig(),
      makeFedOptions(adapter),
      BARE_IMPORTS
    ).catch((e: Error) => e);

    expect(deleted).toMatch(/^chunk-\w+\.js$/);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(`NFBuildAdapter.build reported '${deleted}'`);
    expect(fs.existsSync(path.join(dist, 'remoteEntry.json'))).toBe(false);
  });

  // A bundle still running when the build fails would race the next build of the same name.
  it('waits for every shared bundle before it fails with what one of them threw', async () => {
    const adapter = bundlerAdapter();
    const buildBundle = adapter.build.bind(adapter);
    const failing = sharedBundleOf('chart-lib', { build: 'package' }, 'browser');
    const finished: string[] = [];
    adapter.build = async (name, opts) => {
      if (name === failing) throw new Error('syntax error in chart-lib');
      await new Promise(resolve => setTimeout(resolve, 5));
      const result = await buildBundle(name, opts);
      finished.push(name);
      return result;
    };

    await expect(build(makeFedOptions(adapter))).rejects.toThrow('syntax error in chart-lib');

    expect(finished).toEqual([
      sharedBundleOf('vendor', { build: 'pool', pool: 'vendor' }, 'browser'),
    ]);
  });

  // The forward oracle is the strict bare-import check, which fails the build on a bare import
  // remoteEntry.json does not declare; these are the reverse ones, read from the files on disk.
  describe('chunk imports on disk', () => {
    const scripts = () => fs.readdirSync(dist).filter(file => /\.m?js$/.test(file));
    const read = (file: string) => fs.readFileSync(path.join(dist, file), 'utf-8');
    // Every quoted specifier that starts with `./` and names a script.
    const relativeImports = (code: string) =>
      [...code.matchAll(/['"`](\.\/[^'"`]+\.m?js)['"`]/g)].map(m => m[1]!);
    const importsEagerly = (info: FederationInfo, specifierOf: (file: string) => string) => {
      for (const { roots, eager } of ownersOf(info)) {
        const code = [...roots, ...eager].map(read).join('\n');
        for (const file of eager) {
          expect(code, `${roots[0]} lists ${file}`).toContain(`'${specifierOf(file)}'`);
        }
      }
    };

    it('imports every chunk relatively by default, and names only published files', async () => {
      const { published } = await build();

      const files = new Set([
        ...ownersOf(published).flatMap(({ roots }) => roots),
        ...filesWith(...CHUNK_MARKERS),
      ]);
      for (const file of scripts()) {
        for (const specifier of relativeImports(read(file))) {
          expect(files.has(specifier.slice(2)), `${file} imports ${specifier}`).toBe(true);
        }
      }
      importsEagerly(published, file => `./${file}`);
    });

    it('writes no chunk row into importmap.json by default', async () => {
      await build();

      expect(Object.keys(readImportMap().imports).filter(key => key.includes('chunk-'))).toEqual(
        []
      );
    });

    it('imports every chunk by its bare stem under chunkFiles.relative: false', async () => {
      const { published } = await build(makeFedOptions(), bareConfig());

      const chunkFiles = filesWith(...CHUNK_MARKERS);
      const rows = chunkFiles.map(file => [stemOf(file), file]);
      expect(Object.entries(published.chunkImports!)).toEqual(rows);
      expect(readImportMap().imports).toMatchObject(
        Object.fromEntries(rows.map(([specifier, file]) => [specifier, `./${file}`]))
      );
      for (const file of scripts()) {
        const relative = relativeImports(read(file)).filter(s => chunkFiles.includes(s.slice(2)));
        expect(relative, file).toEqual([]);
      }
      expect(exposedChunks(published)).toEqual({
        './Home': filesWith('home-core', 'exposed-shared'),
        './Cart': filesWith('exposed-shared', 'common'),
      });
      importsEagerly(published, stemOf);
    });
  });

  // Every chunk file, shared and exposed, takes the prefix, and so does every import of it.
  it('names every chunk after the configured file prefix', async () => {
    await build(makeFedOptions(), {
      ...makeConfig(),
      chunkFiles: { prefix: 'c.', relative: true },
    });

    const files = filesWith(...CHUNK_MARKERS);
    for (const file of files) {
      expect(file).toMatch(/^c\.[A-Z2-7]{8}\.js$/);
      expect(fs.existsSync(path.join(dist, file))).toBe(true);
    }
    expect(fs.readdirSync(dist).filter(file => file.startsWith('chunk-'))).toEqual([]);
  });

  it('returns what it publishes', async () => {
    const { returned, published } = await build();

    expect(JSON.parse(JSON.stringify(returned))).toEqual(published);
  });
});
