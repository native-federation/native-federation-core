import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered, type FlatEntry } from '../../config/__test-helpers__/shared-packages.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type {
  ChunkImport,
  DenseSharedInfo,
  FederationInfo,
} from '../../domain/core/federation-info.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
import { createFederationCache } from '../cache/federation-cache.js';
import { createFakeBuildAdapter } from './__test-helpers__/fake-build-adapter.js';
import { setBuildAdapter } from './build-adapter.js';
import { buildForFederation } from './build-for-federation.js';
import { rebuildForFederation } from './rebuild-for-federation.js';
import { chunkStem } from '../../domain/core/chunk.js';
import { typescriptInstances } from '../../typescript/__test-helpers__/typescript-providers.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

// The real build path, unmocked from the plan to remoteEntry.json on disk: only the bundler is
// faked. It writes what esbuild would, relative `./chunk-*.js` imports between its own files, and
// core does the rest (renaming chunks by content, the records, and under
// features.chunksInImportMap rewriting chunk imports to bare stems).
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
    sharedMappings: mappingPackages({ 'my-lib': MY_LIB }),
    externals: [],
    platform: 'browser',
    chunkNames: { filePrefix: 'chunk-' },
    features: {
      integrityHashes: false,
      // Fails the build on any bare import remoteEntry.json does not declare.
      strictImports: true,
      chunksInImportMap: false,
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

// The tuples an owner publishes for the chunks carrying these markers.
const listed = (eager: string[], lazy: string[] = [], bare = false): ChunkImport[] => {
  const tuples = (markers: string[], load: 0 | 1) =>
    markers
      .map(fileWith)
      .map((file): ChunkImport => (bare ? [load, file, chunkStem(file)] : [load, file]));
  return [...tuples(eager, 1), ...tuples(lazy, 0)].sort(([, a], [, b]) => (a < b ? -1 : 1));
};

const filesOf = (chunks: ChunkImport[] | undefined) => (chunks ?? []).map(([, file]) => file);

// Every owner with the files it starts from and the chunks it lists.
const ownersOf = (info: FederationInfo) => [
  ...info.exposes.map(e => ({ roots: [e.outFileName], chunks: e.chunks })),
  ...(info.shared as DenseSharedInfo[]).map(s => ({
    roots: Object.values(s.entries),
    chunks: s.chunks,
  })),
];

const record = (info: FederationInfo, packageName: string) =>
  info.shared.find(s => s.packageName === packageName) as DenseSharedInfo;

// The whole wire format a runtime reads: shared packages, a mapping, exposed modules and split
// chunks, written out by hand (no snapshot file) so a format change shows up as an edit to this
// row. Chunk and entry names are content hashes, so they only move when the fixture's bytes do.
const remoteEntry = (): FederationInfo => ({
  $version: 'v5',
  name: 'mfe',
  exposes: [
    {
      key: './Home',
      outFileName: 'Home.kr9uwudepm.js',
      chunks: [
        [1, 'chunk-E4LY4AS4.js'],
        [0, 'chunk-MV6JVKWS.js'],
        [1, 'chunk-O4YEPRQO.js'],
      ],
    },
    {
      key: './Cart',
      outFileName: 'Cart.Cm_8wSwFKe.js',
      chunks: [
        [1, 'chunk-O4YEPRQO.js'],
        [1, 'chunk-U2RE6XH5.js'],
      ],
    },
  ],
  shared: [
    {
      packageName: 'chart-lib',
      entries: {
        'chart-lib': 'chart_lib.HD9Fz5DZUu.js',
        'chart-lib/extras': 'chart_lib_extras.m_i1nERkcp.js',
      },
      chunks: [
        [1, 'chunk-73TKEKZO.js'],
        [1, 'chunk-DDRR2KHV.js'],
        [0, 'chunk-E4TBSRPU.js'],
        [0, 'chunk-OCDHTTJP.js'],
        [1, 'chunk-SDY535X5.js'],
      ],
      preload: true,
      requiredVersion: '^1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
    },
    {
      packageName: 'tslib',
      entries: { tslib: 'tslib.VTI-7ZJCZi.js' },
      chunks: [
        [1, 'chunk-3JS3MFFU.js'],
        [1, 'chunk-U2RE6XH5.js'],
      ],
      pool: 'vendor',
      requiredVersion: '^1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
    },
    {
      packageName: 'tiny-lib',
      entries: { 'tiny-lib': 'tiny_lib.mbu0Y1MMT1.js' },
      chunks: [[1, 'chunk-U2RE6XH5.js']],
      pool: 'vendor',
      requiredVersion: '^1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
    },
    {
      packageName: 'my-lib',
      entries: { 'my-lib': 'my_lib.nHg2DaVl8e.js' },
      chunks: [[1, 'chunk-4A5BQSGU.js']],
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
  for (const record of info.shared as DenseSharedInfo[]) {
    for (const key of Object.keys(record.entries)) {
      record.entries[key] = devNames[record.entries[key]!]!;
    }
  }
  (info.shared[3] as DenseSharedInfo).dev = { entryPoint: MY_LIB };
  const [home, cart] = info.exposes;
  info.exposes = [
    { ...home!, outFileName: 'Home.js', dev: { entryPoint: sourceOf('src/home.ts') } },
    { ...cart!, outFileName: 'Cart.js', dev: { entryPoint: sourceOf('src/cart.ts') } },
  ];
  return info;
}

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
      './Home': listed(['home-core', 'exposed-shared'], ['home-route']),
      './Cart': listed(['exposed-shared', 'common']),
    });
    expect(fileWith('home-core')).not.toBe('chunk-HOMEAAAA.js');
  });

  // chart-lib/extras is a second entry: initial is the union of both entries' static closures, and
  // a chunk only an import() reaches, directly or from inside another chunk, is listed without it.
  it('lists the chunks each shared record reaches from all of its entries', async () => {
    const { published } = await build();

    expect(record(published, 'chart-lib').chunks).toEqual(
      listed(['chart-core', 'chart-deep', 'extras-core'], ['chart-lazy', 'chart-deep-lazy'])
    );
  });

  it('lists the chunks of a mapping record', async () => {
    const { published } = await build();

    expect(record(published, 'my-lib').chunks).toEqual(listed(['my-lib-core']));
  });

  it('lists a chunk an exposed module and a shared record both reach in both maps', async () => {
    const { published } = await build();
    const common = fileWith('common');

    expect(record(published, 'tslib').chunks).toContainEqual([1, common]);
    expect(published.exposes.find(e => e.key === './Cart')!.chunks).toContainEqual([1, common]);
  });

  // One pool bundle builds both packages, so both import the one copy of common relatively.
  it('lets the members of a pool reach one pool chunk relatively', async () => {
    const { published } = await build();
    const common = fileWith('common');

    for (const name of ['tslib', 'tiny-lib']) {
      const { chunks, entries } = record(published, name);
      expect(chunks, name).toContainEqual([1, common]);
      const entry = fs.readFileSync(path.join(dist, entries[name]!), 'utf-8');
      expect(entry, name).toContain(`'./${common}'`);
    }
  });

  // Each record lists its own chunks, so a bundle name or a list per bundle has nothing to add.
  it('publishes no top-level chunks, no bundle and no chunk record', async () => {
    const { published } = await build();

    expect(published).not.toHaveProperty('chunks');
    for (const shared of published.shared) {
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
      Partial<NormalizedFederationOptions>,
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
      () => ({ ...remoteEntry(), integrity: INTEGRITY }),
    ],
    // Every shared bundle is renamed for node; nothing published names the platform.
    ['a node config', {}, c => ({ ...c, platform: 'node' as const }), remoteEntry],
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
      const entries = (published.shared as DenseSharedInfo[]).flatMap(r =>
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
      const chunks = ownersOf(published).flatMap(({ chunks }) => filesOf(chunks));
      expect(chunks.length).toBeGreaterThan(0);
      const { integrity } = readImportMap();
      for (const file of chunks) {
        expect(published.integrity![file], file).toMatch(/^sha384-/);
        expect(integrity![`./${file}`], file).toBe(published.integrity![file]);
      }
    }
  });

  // A cache hit skips the adapter for shared bundles, so everything published about them comes from
  // the cache entry and the files it copies back.
  // Mapping bundles are uncached, so only they are set up again. Under features.chunksInImportMap
  // the cached bundles carry bare chunk imports, and the hit must list them the same way.
  it.each([false, true])(
    'hits every shared bundle on a second build of an unchanged config and writes the same files (chunksInImportMap %s)',
    async chunksInImportMap => {
      const config = () => {
        const c = makeConfig();
        c.features.chunksInImportMap = chunksInImportMap;
        return c;
      };
      const cold = await build(makeFedOptions(), config());
      const coldMap = readImportMap();
      fs.rmSync(dist, { recursive: true });
      fs.mkdirSync(dist);

      const warm = await build(makeFedOptions(), config());

      expect(warm.adapter.calls.setup.map(s => s.name)).toEqual([
        mappingBundleOf('my-lib'),
        'mapping-or-exposed',
      ]);
      expect(warm.published).toEqual(cold.published);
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
      'mapping-or-exposed',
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
      'mapping-or-exposed': [sourceOf('src/cart.ts'), sourceOf('src/home.ts')],
    });
  });

  // Layout 4 cached flat shared records instead of entry files, so a hit would publish nothing.
  // Under the same minor such an entry must be purged, never read.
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
    [false, false],
    [true, false],
    [true, true],
  ])(
    'publishes the same remoteEntry.json after a watch rebuild (chunksInImportMap %s, dev %s)',
    async (chunksInImportMap, dev) => {
      const config = () => {
        const c = makeConfig();
        c.features.chunksInImportMap = chunksInImportMap;
        return c;
      };
      const fedOptions = { ...makeFedOptions(), dev };
      const fresh = await build(fedOptions, config());

      await rebuildForFederation(config(), fedOptions, BARE_IMPORTS, [sourceOf('src/home.ts')]);

      expect(readPublished()).toEqual(fresh.published);
    }
  );

  // Under features.chunksInImportMap a chunk stem is an import map key; one an external takes too
  // fails the full build. Chunk names are content hashes, so a first build tells the stem.
  it('fails the build when a bare chunk name equals an external', async () => {
    const config = () => {
      const c = makeConfig();
      c.features.chunksInImportMap = true;
      return c;
    };
    await build(makeFedOptions(), config());
    const stem = fileWith('home-core').replace(/\.js$/, '');

    const clashing = config();
    clashing.externals = [...clashing.externals, stem];
    await expect(build(makeFedOptions(), clashing)).rejects.toThrow(
      `is imported as '${stem}', which is also a shared, mapped or external name`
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
      setBuildAdapter(adapter);
      const config = makeConfig();
      config.features.strictImports = strictImports;

      await expect(buildForFederation(config, makeFedOptions(), BARE_IMPORTS)).rejects.toThrow(
        'relative import(s) name no published file'
      );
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

  // The output check must see the chunk lists: chart-lazy is named by chart-lib's list alone, so a
  // check run on the info before the lists are added would only warn about it.
  it('fails the build when a listed chunk is gone from the output folder', async () => {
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

  // The forward oracle is the strict bare-import check, which fails the build on a bare import
  // remoteEntry.json does not declare; these are the reverse ones, read from the files on disk.
  describe('chunk imports on disk', () => {
    const scripts = () => fs.readdirSync(dist).filter(file => /\.m?js$/.test(file));
    const read = (file: string) => fs.readFileSync(path.join(dist, file), 'utf-8');
    // Every quoted specifier that starts with `./` and names a script.
    const relativeImports = (code: string) =>
      [...code.matchAll(/['"`](\.\/[^'"`]+\.m?js)['"`]/g)].map(m => m[1]!);
    const publishedFiles = (info: FederationInfo) =>
      new Set(ownersOf(info).flatMap(({ roots, chunks }) => [...roots, ...filesOf(chunks)]));

    it('imports every chunk relatively by default, and names only published files', async () => {
      const { published } = await build();

      const files = publishedFiles(published);
      for (const file of scripts()) {
        for (const specifier of relativeImports(read(file))) {
          expect(files.has(specifier.slice(2)), `${file} imports ${specifier}`).toBe(true);
        }
      }
      for (const { roots, chunks } of ownersOf(published)) {
        const code = [...roots, ...filesOf(chunks)].map(read).join('\n');
        for (const [, file, specifier] of chunks ?? []) {
          expect(specifier, file).toBeUndefined();
          expect(code, `${roots[0]} lists ${file}`).toContain(`'./${file}'`);
        }
      }
    });

    it('writes no chunk row into importmap.json by default', async () => {
      await build();

      expect(Object.keys(readImportMap().imports).filter(key => key.includes('chunk-'))).toEqual(
        []
      );
    });

    it('imports every chunk by its bare stem under features.chunksInImportMap', async () => {
      const config = makeConfig();
      config.features.chunksInImportMap = true;
      const { published } = await build(makeFedOptions(), config);

      expect(exposedChunks(published)).toEqual({
        './Home': listed(['home-core', 'exposed-shared'], ['home-route'], true),
        './Cart': listed(['exposed-shared', 'common'], [], true),
      });
      const chunkFiles = new Set(ownersOf(published).flatMap(({ chunks }) => filesOf(chunks)));
      for (const file of scripts()) {
        const relative = relativeImports(read(file)).filter(s => chunkFiles.has(s.slice(2)));
        expect(relative, file).toEqual([]);
      }
      const rows = new Map<string, string>();
      for (const { roots, chunks } of ownersOf(published)) {
        const code = [...roots, ...filesOf(chunks)].map(read).join('\n');
        for (const [, file, specifier] of chunks ?? []) {
          expect(specifier).toBe(file.replace(/\.m?js$/, ''));
          expect(code, `${roots[0]} lists ${file}`).toContain(`'${specifier}'`);
          rows.set(specifier!, `./${file}`);
        }
      }
      const { imports } = readImportMap();
      expect(Object.fromEntries([...rows].map(([key]) => [key, imports[key]]))).toEqual(
        Object.fromEntries(rows)
      );
    });
  });

  // Every chunk file, shared and exposed, takes the prefix, and so does every import of it.
  it('names every chunk after the configured file prefix', async () => {
    const { published } = await build(makeFedOptions(), {
      ...makeConfig(),
      chunkNames: { filePrefix: 'c.' },
    });

    const files = ownersOf(published).flatMap(({ chunks }) => filesOf(chunks));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file).toMatch(/^c\.[A-Z2-7]{8}\.js$/);
      expect(fs.existsSync(path.join(dist, file))).toBe(true);
    }
    expect(fs.readdirSync(dist).filter(file => file.startsWith('chunk-'))).toEqual([]);
  });

  it('returns what it publishes', async () => {
    const { returned, published } = await build();

    expect(JSON.parse(JSON.stringify({ $version: 'v5', ...returned }))).toEqual(published);
  });
});
