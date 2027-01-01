import {
  type FixturePackages,
  mappingPackages,
  type VersionSource,
} from '../../config/__test-helpers__/mapping-packages.js';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { mappingBundleOf } from '../../utils/normalize.js';
import * as path from 'path';

import { runExposedAndMappings, startExposedAndMappingRun } from './bundle-exposed-and-mappings.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { createFakeBuildAdapter } from './__test-helpers__/fake-build-adapter.js';
import { logger } from '../../utils/logger.js';
import { integrityForFileCore } from '../../utils/hash.js';
import { assembleFederationInfo } from './assemble-federation-info.js';
import { collectOutputFiles } from '../cache/federation-cache.js';
import type {
  NormalizedFederationConfig,
  NormalizedSharedMappingsConfig,
} from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { SharedInfo } from '../../domain/core/federation-info.contract.js';
import type {
  EntryPoint,
  MappingImportResolver,
  NFBuildAdapter,
  NFBundleOptions,
  SharedCacheKey,
} from '../../domain/core/build-adapter.contract.js';
import { standInAnalyzer } from '../../config/__test-helpers__/stand-in-analyzer.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import type { IoPort } from '../../domain/utils/io-port.contract.js';

const m = (name: string) => mappingBundleOf(name);

type AdapterlessContext = Omit<BuildContext, 'adapter'>;

// One run. Every row names its adapter next to its io; the build reads it from the context.
const bundleExposedAndMappingsCore = async (
  { adapter, io }: { adapter: NFBuildAdapter; io: IoPort },
  config: NormalizedFederationConfig,
  fedOptions: AdapterlessContext,
  ...[bareImports, modifiedFiles, signal]: [string[], string[]?, AbortSignal?]
) => {
  const context = { ...fedOptions, adapter };
  const run = startExposedAndMappingRun(config, context, modifiedFiles, io);
  return runExposedAndMappings({ io }, config, context, run, bareImports, modifiedFiles, signal);
};

// A run with the mapping records assembly makes from the entry files it cached.
async function published(
  deps: Parameters<typeof bundleExposedAndMappingsCore>[0],
  config: NormalizedFederationConfig,
  fedOptions: AdapterlessContext,
  bareImports: string[]
) {
  const info = await bundleExposedAndMappingsCore(deps, config, fedOptions, bareImports);
  return {
    ...info,
    mappings: assembleFederationInfo(config, { ...fedOptions, adapter: deps.adapter }, info).shared,
    outputFiles: collectOutputFiles(fedOptions.federationCache),
  };
}

const entryFiles = (records: SharedInfo[]) => records.flatMap(r => Object.values(r.entries));

// The files core marked as chunks, from what the adapter reported.
const chunkFiles = ({ outputFiles }: Awaited<ReturnType<typeof published>>) =>
  outputFiles
    .filter(f => f.chunk)
    .map(f => f.fileName)
    .sort();

// The chunk an entry imports, by its relative import.
const importedChunk = (io: ReturnType<typeof createMemoryIo>, entryFile: string) =>
  /\.\/(chunk-[A-Z2-7]{8}\.js)/.exec(io.readText(entryFile))![1];

// Core checks that every reported file is in outdir, so the files a fake reports are written to
// memory.
const onDisk = (adapter: NFBuildAdapter, io = createMemoryIo()) => ({
  io,
  adapter: {
    ...adapter,
    async build(...args: Parameters<NFBuildAdapter['build']>) {
      const result = await adapter.build(...args);
      for (const { fileName } of result.outputs) {
        if (!io.exists(fileName)) io.writeText(fileName, 'export {};\n');
      }
      return result;
    },
  },
});

// A production build hashes every entry from its bytes, so the fake has to write them.
const inMemory = () => {
  const io = createMemoryIo();
  return { adapter: createFakeBuildAdapter({ io }), io };
};

// A production entry: `<stem>.<hash>.js`.
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hashed = (stem: string) =>
  expect.stringMatching(new RegExp(`^${escaped(stem)}\\.[\\w-]{10}\\.js$`));

// `versions` is where normalize's version step reads; by default every library is at 1.0.0.
interface MappingFixture {
  sharedMappings?: ImportToPath;
  packages?: FixturePackages;
  versions?: VersionSource;
}

// For a spec's config builder: takes the mappings and packages as a fixture writes them.
function withMappingEntries<T extends Pick<NormalizedFederationConfig, 'features'>>({
  sharedMappings = {},
  packages,
  versions,
  ...config
}: T & MappingFixture): Omit<T, keyof MappingFixture> & {
  sharedMappings: NormalizedSharedMappingsConfig;
} {
  return { ...config, sharedMappings: mappingPackages(sharedMappings, packages, versions) };
}

type ConfigOverrides = Partial<Omit<NormalizedFederationConfig, 'sharedMappings'>> & MappingFixture;

function makeConfig(overrides: ConfigOverrides = {}): NormalizedFederationConfig {
  return withMappingEntries({
    name: 'app',
    exposes: {},
    shared: {},
    externals: [],
    platform: 'browser' as const,
    chunkFiles: { prefix: 'chunk-', relative: true },
    features: {
      integrityHashes: false,
      strictImports: false,
    },
    ...overrides,
  });
}

function makeFedOptions(overrides: Partial<AdapterlessContext> = {}): AdapterlessContext {
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    federationConfig: 'federation.config.js',
    dev: true,
    federationCache: { cachePath: '/cache', analyzer: standInAnalyzer(nodeIo) },
    entryPoints: [],
    ...overrides,
  };
}

describe('bundleExposedAndMappingsCore (via injected build adapter)', () => {
  it('maps exposes and shared mappings from the adapter results', async () => {
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { foo: './libs/foo' },
    });
    const adapter = createFakeBuildAdapter();

    const result = await published(onDisk(adapter), config, makeFedOptions(), ['rxjs']);

    expect(result.exposes).toEqual([
      expect.objectContaining({ key: './Comp', outFileName: 'Comp.js' }),
    ]);
    expect(result.mappings).toEqual([
      expect.objectContaining({ packageName: 'foo', entries: { foo: 'foo.js' } }),
    ]);
    expect(adapter.calls.setup.map(c => [c.name, c.options.kind])).toEqual([
      [m('foo'), 'mapping'],
      ['exposed', 'exposed'],
    ]);
    expect(adapter.calls.build.map(c => c.name)).toEqual([m('foo'), 'exposed']);
  });

  // Pins what each bundle's setup receives when no mapping sets chunks: every bundle splits.
  it('sets up every bundle with chunks on when no mapping sets them', async () => {
    const chunks = true;
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: {
        '@org/a': './libs/a',
        '@org/b': './libs/b',
        '@org/c/x': './libs/c/x',
        '@org/c/y': './libs/c/y',
      },
      packages: {
        '@org/b': { singleton: true, strictVersion: false, build: 'package' },
        '@org/c/*': { singleton: true, strictVersion: false, build: 'package' },
      },
    });
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });

    await bundleExposedAndMappingsCore({ adapter, io }, config, makeFedOptions(), []);

    expect(
      adapter.calls.setup.map(c => ({
        name: c.name,
        chunks: c.options.chunks,
        entryPoints: c.options.entryPoints.map(ep => ep.outName),
      }))
    ).toEqual([
      { name: m('@org/a'), chunks, entryPoints: ['_org_a.js'] },
      { name: m('@org/b'), chunks, entryPoints: ['_org_b.js'] },
      { name: m('@org/c/x'), chunks, entryPoints: ['_org_c_x.js'] },
      { name: m('@org/c/y'), chunks, entryPoints: ['_org_c_y.js'] },
      { name: 'exposed', chunks, entryPoints: ['Comp.js'] },
    ]);
  });

  // core#196: output names keep only [A-Za-z0-9_], and a disk may ignore case, so two entries could
  // share one file: a dev build would serve one for both, and a bundle holding both would fail.
  describe('entries whose names collide', () => {
    const pkg = { singleton: true, strictVersion: false, build: 'package' as const };
    // Each entry's file holds its own name, so a file written over another shows.
    const build = async (overrides: ConfigOverrides, dev: boolean) => {
      const io = createMemoryIo({ caseInsensitive: true });
      const adapter = createFakeBuildAdapter({
        io,
        contents: fileName => `export const name = '${path.basename(fileName)}';\n`,
        inputs: () => ['/ws/a.ts'],
      });
      const result = await published(
        { adapter, io },
        makeConfig(overrides),
        makeFedOptions({ dev }),
        []
      );
      const files = [...result.exposes.map(e => e.outFileName), ...entryFiles(result.mappings)];
      return { files, contents: files.map(file => io.readText(`/ws/dist/${file}`)) };
    };

    // Exposed modules are named first, so a mapping is the one that takes the suffix.
    it.each([
      [
        'two exposed keys that differ only in case',
        { exposes: { './Comp': { file: './a.ts' }, './comp': { file: './b.ts' } } },
        ['Comp.js', 'comp_2.js'],
      ],
      [
        'two mappings in one bundle that differ only in punctuation',
        { sharedMappings: { '@a/b-c': './libs/a', '@a/b_c': './libs/b' } },
        ['_a_b_c.js', '_a_b_c_2.js'],
      ],
      [
        'two mappings in one bundle that differ only in case',
        { sharedMappings: { Foo: './libs/a', foo: './libs/b' } },
        ['Foo.js', 'foo_2.js'],
      ],
      [
        'two mappings in different bundles',
        {
          sharedMappings: { '@org/a-b/x': './libs/a', '@org/a/b-x': './libs/b' },
          packages: { '@org/a-b/x': pkg, '@org/a/b-x': pkg },
        },
        ['_org_a_b_x.js', '_org_a_b_x_2.js'],
      ],
      [
        'a mapping and an exposed module',
        { sharedMappings: { utils: './libs/utils' }, exposes: { './utils': { file: './u.ts' } } },
        ['utils.js', 'utils_2.js'],
      ],
      [
        'a mapping and an exposed module that differ only in case',
        { sharedMappings: { button: './libs/b' }, exposes: { './Button': { file: './b.ts' } } },
        ['Button.js', 'button_2.js'],
      ],
    ])('gives each its own file: %s', async (_label, overrides, expected) => {
      const { files, contents } = await build(overrides, true);

      expect(files).toEqual(expected);
      expect(new Set(contents).size).toBe(2);
    });

    it('builds two exposed keys that differ only in case in production', async () => {
      const { files, contents } = await build(
        { exposes: { './Comp': { file: './a.ts' }, './comp': { file: './b.ts' } } },
        false
      );

      expect(new Set(files.map(file => file.toLowerCase())).size).toBe(2);
      expect(new Set(contents).size).toBe(2);
    });
  });

  // Every output, assets included.
  it('throws on a reported asset missing from outdir', async () => {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({
      results: () => {
        io.setFile('/ws/dist/Comp.js', 'export {};\n');
        return [{ fileName: '/ws/dist/Comp.js' }, { fileName: '/ws/dist/Comp.css' }];
      },
    });

    await expect(
      bundleExposedAndMappingsCore(
        { adapter, io },
        makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } }),
        makeFedOptions(),
        []
      )
    ).rejects.toThrow("NFBuildAdapter.build returned '/ws/dist/Comp.css', missing from outdir");
  });

  // Dev, so no later read of the entry masks a check that skipped it.
  it('throws on a reported entry missing from outdir', async () => {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({
      results: () => {
        io.setFile('/ws/dist/sub/Comp.js', 'export {};\n');
        return [{ fileName: '/ws/dist/sub/Comp.js', entry: 'Comp.js' }];
      },
    });

    await expect(
      bundleExposedAndMappingsCore(
        { adapter, io },
        makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } }),
        makeFedOptions({ dev: true }),
        []
      )
    ).rejects.toThrow("NFBuildAdapter.build returned '/ws/dist/sub/Comp.js', missing from outdir");
  });

  // Per bundle, replaced by each build of it; a new cache per `init` starts the record empty.
  describe('inputs', () => {
    const config = () =>
      makeConfig({
        sharedMappings: { '@org/a': './libs/a' },
        exposes: { './Comp': { file: './src/comp.ts' } },
      });

    it('keeps the inputs each bundle reported, rebuilds included', async () => {
      let round = 0;
      const adapter = createFakeBuildAdapter({
        inputs: name => [`/ws/${name}/${round}.ts`, '/ws/libs/shared.ts'],
      });
      const fedOptions = makeFedOptions();

      const inputsOf = () =>
        Object.fromEntries(
          Object.entries(fedOptions.federationCache.builtBundles ?? {}).map(([name, built]) => [
            name,
            built.inputs,
          ])
        );

      await bundleExposedAndMappingsCore(onDisk(adapter), config(), fedOptions, []);
      expect(inputsOf()).toEqual({
        [m('@org/a')]: [`/ws/${m('@org/a')}/0.ts`, '/ws/libs/shared.ts'],
        exposed: ['/ws/exposed/0.ts', '/ws/libs/shared.ts'],
      });

      // Both bundles read shared.ts, so both rebuild.
      round = 1;
      await bundleExposedAndMappingsCore(
        onDisk(adapter),
        config(),
        fedOptions,
        [],
        ['/ws/libs/shared.ts']
      );
      expect(inputsOf()).toEqual({
        [m('@org/a')]: [`/ws/${m('@org/a')}/1.ts`, '/ws/libs/shared.ts'],
        exposed: ['/ws/exposed/1.ts', '/ws/libs/shared.ts'],
      });
    });

    it('adds the nearest package.json of an input outside the workspace', async () => {
      const io = createMemoryIo()
        .setFile('/lib/src/index.ts', '')
        .setFile('/lib/package.json', '{}');
      const adapter = createFakeBuildAdapter({ io, inputs: () => ['/lib/src/index.ts'] });
      const fedOptions = makeFedOptions();

      await bundleExposedAndMappingsCore({ adapter, io }, config(), fedOptions, []);

      const { exposed } = fedOptions.federationCache.builtBundles!;
      expect(exposed!.inputs).toEqual(['/lib/src/index.ts', '/lib/package.json']);
    });

    // A watcher fed from fb.inputs would miss every save in such a bundle.
    it('warns once per bundle when a dev build reports no inputs', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const adapter = createFakeBuildAdapter({ inputs: () => [] });
      const fedOptions = makeFedOptions({ dev: true });

      await bundleExposedAndMappingsCore(onDisk(adapter), config(), fedOptions, []);
      await bundleExposedAndMappingsCore(onDisk(adapter), config(), fedOptions, [], ['/ws/x.ts']);

      const messages = warn.mock.calls.map(([m]) => String(m));
      expect(messages).toEqual([
        expect.stringContaining(`reported no inputs for '${m('@org/a')}'`),
        expect.stringContaining("reported no inputs for 'exposed'"),
      ]);
      warn.mockRestore();
    });

    it('stays quiet about empty inputs in a production build', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const { io } = inMemory();
      const adapter = createFakeBuildAdapter({ io, inputs: () => [] });

      await bundleExposedAndMappingsCore(
        { adapter, io },
        config(),
        makeFedOptions({ dev: false }),
        []
      );

      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  it('leaves the adapter alone for a side that has no entry points', async () => {
    const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } });
    const adapter = createFakeBuildAdapter();

    await bundleExposedAndMappingsCore(onDisk(adapter), config, makeFedOptions(), []);

    expect(adapter.calls.setup.map(c => c.name)).toEqual(['exposed']);
  });

  // core#156: an adapter would resolve a bare outputPath against cwd, so exposed modules and
  // mappings would land apart from remoteEntry.json.
  it('hands the adapter an outdir resolved against workspaceRoot', async () => {
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { foo: './libs/foo' },
    });
    const adapter = createFakeBuildAdapter();

    await bundleExposedAndMappingsCore(onDisk(adapter), config, makeFedOptions(), []);

    expect(adapter.calls.setup.map(c => c.options.outdir)).toEqual(['/ws/dist', '/ws/dist']);
  });

  it('keeps an absolute outputPath as the outdir', async () => {
    const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } });
    const adapter = createFakeBuildAdapter();

    await bundleExposedAndMappingsCore(
      onDisk(adapter),
      config,
      makeFedOptions({ outputPath: '/out/dist' }),
      []
    );

    expect(adapter.calls.setup[0]!.options.outdir).toBe('/out/dist');
  });

  // Core keeps `key` and `element` on its own entries, and the adapter gets
  // copies sorted by outName: a bundler orders a shared chunk's modules by entry order, so config
  // key order would otherwise move chunk names.
  it('hands setup copies holding only fileName and outName, sorted by outName', async () => {
    const config = makeConfig({
      exposes: {
        './Zeta': { file: './src/zeta.ts', element: 'x-zeta' },
        './Alpha': { file: './src/alpha.ts' },
      },
      sharedMappings: { '@org/z': '/ws/libs/z', '@org/a': '/ws/libs/a' },
      // One package, so both mappings are entry points of one bundle.
      packages: { '@org': { singleton: true, strictVersion: false } },
    });
    const adapter = createFakeBuildAdapter();

    await bundleExposedAndMappingsCore(onDisk(adapter), config, makeFedOptions(), []);

    expect(adapter.calls.setup.map(c => c.options.entryPoints)).toEqual([
      [
        { fileName: '/ws/libs/a', outName: '_org_a.js' },
        { fileName: '/ws/libs/z', outName: '_org_z.js' },
      ],
      [
        { fileName: path.resolve('/ws', 'src/alpha.ts'), outName: 'Alpha.js' },
        { fileName: path.resolve('/ws', 'src/zeta.ts'), outName: 'Zeta.js' },
      ],
    ]);
    for (const { options } of adapter.calls.setup) {
      for (const ep of options.entryPoints)
        expect(Object.keys(ep)).toEqual(['fileName', 'outName']);
    }
  });

  // An adapter may resolve a relative expose against cwd, so a build run from outside the
  // workspace would not find its exposed modules.
  it('hands the adapter exposed entry points resolved against workspaceRoot', async () => {
    const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } });
    const adapter = createFakeBuildAdapter();

    const result = await bundleExposedAndMappingsCore(
      onDisk(adapter),
      config,
      makeFedOptions(),
      []
    );

    const resolved = path.resolve('/ws', 'src/comp.ts');
    expect(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName).toBe(resolved);
    expect(result.exposes[0]!.dev).toEqual({ entryPoint: resolved.replace(/\\/g, '/') });
  });

  // An adapter may match the bundler's outputs to its entries by source file.
  describe('entry files', () => {
    const entriesOf = (adapter: ReturnType<typeof createFakeBuildAdapter>) =>
      adapter.calls.setup.map(c => c.options.entryPoints.map(ep => ep.fileName));

    it.each([
      ['without its extension', './src/comp', '/ws/src/comp.ts', '/ws/src/comp.ts'],
      ['as a folder', './src/comp', '/ws/src/comp/index.ts', '/ws/src/comp/index.ts'],
      ['in full', './src/comp.ts', '/ws/src/comp.ts', '/ws/src/comp.ts'],
      // A bundler plugin may supply it; otherwise the bundler reports it.
      ['that does not exist', './src/comp', '/ws/src/other.ts', '/ws/src/comp'],
    ])('resolves an exposed file given %s', async (_, file, onDiskFile, expected) => {
      const io = createMemoryIo().setFile(onDiskFile, '');
      const adapter = createFakeBuildAdapter({ io });

      const result = await bundleExposedAndMappingsCore(
        { io, adapter },
        makeConfig({ exposes: { './Comp': { file } } }),
        makeFedOptions(),
        []
      );

      expect(entriesOf(adapter)).toEqual([[path.resolve(expected)]]);
      // The published record keeps the path the config names.
      expect(result.exposes[0]!.dev!.entryPoint).toBe(
        path.resolve('/ws', file).replace(/\\/g, '/')
      );
    });

    it('resolves a mapping entry', async () => {
      const io = createMemoryIo().setFile('/ws/libs/a/index.ts', '');
      const adapter = createFakeBuildAdapter({ io });

      await bundleExposedAndMappingsCore(
        { io, adapter },
        makeConfig({ sharedMappings: { '@org/a': '/ws/libs/a' } }),
        makeFedOptions(),
        []
      );

      expect(entriesOf(adapter)).toEqual([[path.resolve('/ws/libs/a/index.ts')]]);
    });

    it('keeps a symlink, which a bundler may be told to preserve', async () => {
      const io = createMemoryIo().setFile('/real/comp.ts', '').setSymlink('/ws/src', '/real');
      const adapter = createFakeBuildAdapter({ io });

      await bundleExposedAndMappingsCore(
        { io, adapter },
        makeConfig({ exposes: { './Comp': { file: './src/comp' } } }),
        makeFedOptions(),
        []
      );

      expect(entriesOf(adapter)).toEqual([[path.resolve('/ws/src/comp.ts')]]);
    });

    it('sets the bundle up again when an entry moved between rebuilds, and only then', async () => {
      const io = createMemoryIo().setFile('/ws/src/comp.ts', '');
      let input = '/ws/src/comp.ts';
      const adapter = createFakeBuildAdapter({ io, inputs: () => [input] });
      const fedOptions = makeFedOptions();
      const build = (modifiedFiles?: string[]) =>
        bundleExposedAndMappingsCore(
          { io, adapter },
          makeConfig({ exposes: { './Comp': { file: './src/comp' } } }),
          fedOptions,
          [],
          modifiedFiles
        );

      await build();
      await build(['/ws/src/comp.ts']);
      expect(entriesOf(adapter)).toEqual([[path.resolve('/ws/src/comp.ts')]]);

      io.remove('/ws/src/comp.ts');
      io.setFile('/ws/src/comp/index.ts', '');
      input = '/ws/src/comp/index.ts';
      const moved = ['/ws/src/comp.ts', '/ws/src/comp/index.ts'];
      await build(moved);
      expect(entriesOf(adapter).slice(1)).toEqual([[path.resolve('/ws/src/comp/index.ts')]]);
      expect(adapter.calls.build.at(-1)!.modifiedFiles).toEqual(moved);

      await build(['/ws/src/comp/index.ts']);
      expect(adapter.calls.setup).toHaveLength(2);
      expect(adapter.calls.build).toHaveLength(4);
    });
  });

  // path.join would nest it: /ws/abs/src/comp.ts.
  it('passes an absolute expose through unchanged', async () => {
    const file = path.resolve('/abs/src/comp.ts');
    const config = makeConfig({ exposes: { './Comp': { file } } });
    const adapter = createFakeBuildAdapter();

    const result = await bundleExposedAndMappingsCore(
      onDisk(adapter),
      config,
      makeFedOptions(),
      []
    );

    expect(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName).toBe(file);
    expect(result.exposes[0]!.dev).toEqual({ entryPoint: file.replace(/\\/g, '/') });
  });

  describe('exposed outNames', () => {
    const outNames = (adapter: ReturnType<typeof createFakeBuildAdapter>) =>
      adapter.calls.setup.at(-1)!.options.entryPoints.map(ep => ep.outName);

    it('keeps the last segment of the key as a flat file name', async () => {
      const config = makeConfig({
        exposes: { './Comp': { file: './src/comp.ts' }, './nested/Other': { file: './src/o.ts' } },
      });
      const adapter = createFakeBuildAdapter();

      await bundleExposedAndMappingsCore(onDisk(adapter), config, makeFedOptions(), []);

      expect(outNames(adapter)).toEqual(['Comp.js', 'Other.js']);
    });

    // An adapter may name a file `path.parse(outName).name`, so './a/Cmp' and './b/Cmp' would
    // write one file.
    it('gives a second key with the same last segment its own name, in a hashed build', async () => {
      const config = makeConfig({
        exposes: {
          './a/Cmp': { file: './src/a.ts' },
          './b/Cmp': { file: './src/b.ts' },
          './Cmp_2': { file: './src/c.ts' },
          './c/Cmp': { file: './src/d.ts' },
        },
      });
      const io = createMemoryIo();
      const adapter = createFakeBuildAdapter({
        io,
        results: () =>
          outNames(adapter).map((outName, i) => ({
            fileName: `/ws/dist/${path.parse(outName).name}-HASH000${i}.js`,
            entry: outName,
          })),
        contents: fileName => `export const name = '${path.basename(fileName)}';\n`,
      });

      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        config,
        makeFedOptions({ dev: false }),
        []
      );

      // './Cmp_2' does not collide, so it keeps its name and the duplicate skips past it.
      expect(outNames(adapter)).toEqual(['Cmp.js', 'Cmp_2.js', 'Cmp_3.js', 'Cmp_4.js']);
      expect(result.exposes.map(e => [e.key, e.outFileName])).toEqual([
        ['./a/Cmp', hashed('Cmp')],
        ['./b/Cmp', hashed('Cmp_3')],
        ['./Cmp_2', hashed('Cmp_2')],
        ['./c/Cmp', hashed('Cmp_4')],
      ]);
    });

    // Equal bytes: a stem cut at the first dot would name both `foo.<hash>.js`.
    it("gives './foo.bar' and './foo.baz' distinct names in a hashed build", async () => {
      const config = makeConfig({
        exposes: { './foo.bar': { file: './src/a.ts' }, './foo.baz': { file: './src/b.ts' } },
      });
      const { adapter, io } = inMemory();

      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        config,
        makeFedOptions({ dev: false }),
        []
      );

      expect(result.exposes.map(e => [e.key, e.outFileName])).toEqual([
        ['./foo.bar', hashed('foo.bar')],
        ['./foo.baz', hashed('foo.baz')],
      ]);
    });
  });

  // The un-annotated baseline: the fixture's version step finds 1.0.0, and the record takes '~'
  // on it.
  it('emits the defaults for an un-annotated mapping', async () => {
    const config = makeConfig({ sharedMappings: { foo: './libs/foo' } });

    const result = await published(inMemory(), config, makeFedOptions({ dev: false }), []);

    expect(result.mappings[0]).toEqual({
      packageName: 'foo',
      entries: { foo: hashed('foo') },
      requiredVersion: '~1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
      dev: undefined,
    });
  });

  it('applies a configured mapping override', async () => {
    const config = makeConfig({
      sharedMappings: { foo: './libs/foo' },
      packages: {
        foo: {
          singleton: false,
          strictVersion: true,
          version: '2.1.3',
          shareScope: 'custom',
        },
      },
    });

    const result = await published(inMemory(), config, makeFedOptions({ dev: false }), []);

    expect(result.mappings[0]).toMatchObject({
      packageName: 'foo',
      singleton: false,
      strictVersion: true,
      version: '2.1.3',
      // Derived from the explicit version, floored.
      requiredVersion: '~2.1.0',
      shareScope: 'custom',
    });
  });

  it('lets an explicit requiredVersion win over the derived one', async () => {
    const config = makeConfig({
      sharedMappings: { foo: './libs/foo' },
      packages: {
        foo: { singleton: true, strictVersion: true, version: '2.1.3', requiredVersion: '^2.0.0' },
      },
    });

    const result = await published(inMemory(), config, makeFedOptions({ dev: false }), []);

    expect(result.mappings[0]).toMatchObject({ requiredVersion: '^2.0.0', version: '2.1.3' });
  });

  // Normalize resolves both fields (required-version.ts); the record copies them. The base is
  // 2.1.3, not x.y.0, so a floored range differs from an unfloored one.
  describe('requiredVersion as a range format', () => {
    async function mappingFor(cfg: FixturePackages[string], library = '2.1.3') {
      const root = path.parse(process.cwd()).root;
      const versions = {
        io: createMemoryIo().setFile(
          path.join(root, 'package.json'),
          JSON.stringify({ version: library })
        ),
        workspaceRoot: root,
      };
      const config = makeConfig({
        sharedMappings: { foo: './libs/foo' },
        packages: { foo: { singleton: true, strictVersion: true, ...cfg } },
        versions,
      });

      const result = await published(inMemory(), config, makeFedOptions({ dev: false }), []);
      return result.mappings[0]!;
    }

    // 4.x published '~2.1.3'.
    it.each([
      ['unset', {}, '~2.1.0'],
      ["'auto'", { requiredVersion: 'auto' }, '~2.1.0'],
      ['{}', { requiredVersion: {} }, '~2.1.0'],
      ["{ range: '^' }", { requiredVersion: { range: '^' as const } }, '^2.0.0'],
      ["{ range: 'exact' }", { requiredVersion: { range: 'exact' as const } }, '2.1.3'],
      [
        "{ range: '^', floor: false }",
        { requiredVersion: { range: '^' as const, floor: false } },
        '^2.1.3',
      ],
      ["'^2.0.0'", { requiredVersion: '^2.0.0' }, '^2.0.0'],
      ["'>=1.0.0 <3.0.0'", { requiredVersion: '>=1.0.0 <3.0.0' }, '>=1.0.0 <3.0.0'],
    ])('derives %s from the library version', async (_, cfg, requiredVersion) => {
      expect(await mappingFor(cfg)).toMatchObject({ requiredVersion, version: '2.1.3' });
    });

    it('takes an explicit version over the library one', async () => {
      expect(await mappingFor({ version: '3.0.0' })).toMatchObject({
        requiredVersion: '~3.0.0',
        version: '3.0.0',
      });
    });

    it.each([
      [
        'beside a version',
        { version: '2.1.3', requiredVersion: { version: '3.0.0', range: '^' as const } },
      ],
      ['alone', { requiredVersion: { version: '3.0.0', range: '^' as const } }],
    ])('lets the version inside requiredVersion drive both fields, %s', async (_, cfg) => {
      expect(await mappingFor(cfg)).toMatchObject({ requiredVersion: '^3.0.0', version: '3.0.0' });
    });

    it.each(['auto', ''])("reads requiredVersion: { version: '%s' } as unset", async version => {
      expect(await mappingFor({ requiredVersion: { version, range: '^' } })).toMatchObject({
        requiredVersion: '^2.0.0',
        version: '2.1.3',
      });
    });

    it('keeps a prerelease tag attached', async () => {
      expect(await mappingFor({}, '2.1.0-next.1')).toMatchObject({
        requiredVersion: '~2.1.0-next.1',
        version: '2.1.0-next.1',
      });
      expect(await mappingFor({ requiredVersion: { range: '^' } }, '1.0.0-rc-1')).toMatchObject({
        requiredVersion: '^1.0.0-rc-1',
      });
    });

    // 4.x published a range the version fails.
    it('throws for a range the version fails, naming the package', async () => {
      await expect(mappingFor({ requiredVersion: '^3.0.0' })).rejects.toThrow(
        "'foo' requires '^3.0.0', which its version 2.1.3 does not satisfy."
      );
    });

    // 4.x published the range as the record's version.
    it('throws for a version that is not exact, naming the package', async () => {
      await expect(mappingFor({ version: '^2.0.0' })).rejects.toThrow(
        `Shared mapping package 'foo' has version "^2.0.0", which is not an exact version.`
      );
    });

    // 4.x read '' as 'auto'.
    it.each(['', 'workspace:*', 'latest'])(
      'throws for requiredVersion %j',
      async requiredVersion => {
        await expect(mappingFor({ requiredVersion })).rejects.toThrow(
          `'foo' sets requiredVersion ${JSON.stringify(requiredVersion)}, which is not a semver range.`
        );
      }
    );

    // federation.config.js is plain JS, so null gets past the types; 4.x read it as unset.
    it('throws for a null requiredVersion', async () => {
      await expect(mappingFor({ requiredVersion: null as unknown as undefined })).rejects.toThrow(
        "'foo' sets requiredVersion to null"
      );
    });

    it.each([
      ['minor', '^'],
      ['patch', '~'],
    ])("throws for range: '%s', naming '%s'", async (range, renamed) => {
      await expect(mappingFor({ requiredVersion: { range } as never })).rejects.toThrow(
        `requiredVersion: { range: '${range}' } was removed in v5. Use range: '${renamed}'.`
      );
    });
  });

  // The config table is keyed by the pattern the user wrote, not the resolved import.
  it('matches a resolved mapping import against its wildcard pattern', async () => {
    const config = makeConfig({
      sharedMappings: { '@org/ui/button': './libs/ui/button' },
      packages: { '@org/ui/*': { singleton: false, strictVersion: false } },
    });

    const result = await published(inMemory(), config, makeFedOptions({ dev: false }), []);

    expect(result.mappings[0]).toMatchObject({
      packageName: '@org/ui/button',
      singleton: false,
    });
  });

  it.each([
    ["export * from './chunk-AAAAAAAA.js';\n"],
    ['export const l=()=>import(`./chunk-AAAAAAAA.js`);\n'],
  ])(
    'names chunks after their content and points the rewritten entries at them: %s',
    async entryText => {
      const io = createMemoryIo();
      const config = makeConfig({
        exposes: { './Comp': { file: './src/comp.ts' } },
      });
      const adapter = createFakeBuildAdapter({
        results: () => {
          io.setFile('/ws/dist/Comp.js', entryText);
          io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
          return [{ fileName: '/ws/dist/Comp.js' }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
        },
      });

      const result = await published({ adapter, io }, config, makeFedOptions(), []);

      const [chunk] = chunkFiles(result);
      expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
      expect(chunk).not.toBe('chunk-AAAAAAAA.js');
      expect(io.isFile(`/ws/dist/${chunk}`)).toBe(true);
      expect(io.isFile('/ws/dist/chunk-AAAAAAAA.js')).toBe(false);
      expect(io.readText('/ws/dist/Comp.js')).toContain(`./${chunk}`);
      expect(io.readText('/ws/dist/Comp.js')).not.toContain('AAAAAAAA');
    }
  );

  // Chunks share one flat folder in every mode, so a dev build names them by content too; only
  // the entries keep their dev names.
  it('names a chunk chunk-<hash>.js in a dev build, whatever the bundler called it', async () => {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({
      results: () => {
        io.setFile('/ws/dist/Comp.js', "export * from './576.js';\n");
        io.setFile('/ws/dist/576.js', 'export const a = 1;\n');
        return [
          { fileName: '/ws/dist/Comp.js' },
          { fileName: '/ws/dist/576.js', kind: 'chunk' as const },
        ];
      },
    });

    const result = await published(
      { adapter, io },
      makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } }),
      makeFedOptions({ dev: true }),
      []
    );

    const [chunk] = chunkFiles(result);
    expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
    expect(result.exposes[0]!.outFileName).toBe('Comp.js');
    expect(io.readText('/ws/dist/Comp.js')).toBe(`export * from './${chunk}';\n`);
  });

  // A bundler may emit a chunk for a dynamic import although the bundle does not split.
  it('names a reported chunk with chunks off', async () => {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({
      results: () => {
        io.setFile('/ws/dist/foo.js', "export const l = () => import('./576.js');\n");
        io.setFile('/ws/dist/576.js', 'export const a = 1;\n');
        return [{ fileName: '/ws/dist/foo.js' }, { fileName: '/ws/dist/576.js' }];
      },
    });

    const result = await published(
      { adapter, io },
      makeConfig({
        sharedMappings: { foo: './libs/foo' },
        packages: { foo: { singleton: true, strictVersion: false, chunks: false } },
      }),
      makeFedOptions(),
      []
    );

    expect(adapter.calls.setup.map(c => c.options.chunks)).toEqual([false]);
    const [chunk] = chunkFiles(result);
    expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
    expect(io.readText('/ws/dist/foo.js')).toContain(`import('./${chunk}')`);
  });

  // A chunk is a non-entry script the adapter reported: an entry, or a file left in the folder by
  // an earlier build, is no chunk and keeps its relative import under chunkFiles.relative: false.
  it('makes only the reported chunks of a bundle bare', async () => {
    const io = createMemoryIo().setFile('/ws/dist/stale-AAAAAAAA.js', 'export const s = 1;\n');
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' }, './Other': { file: './src/other.ts' } },
      chunkFiles: { prefix: 'chunk-', relative: false },
      features: { integrityHashes: false, strictImports: false },
    });
    const adapter = createFakeBuildAdapter({
      results: () => {
        io.setFile(
          '/ws/dist/Comp.js',
          "import './Other.js';\nimport './stale-AAAAAAAA.js';\nexport * from './chunk-AAAAAAAA.js';\n"
        );
        io.setFile('/ws/dist/Other.js', 'export const o = 1;\n');
        io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
        return ['Comp.js', 'Other.js', 'chunk-AAAAAAAA.js'].map(f => ({
          fileName: `/ws/dist/${f}`,
        }));
      },
    });

    await bundleExposedAndMappingsCore({ adapter, io }, config, makeFedOptions(), []);

    const comp = io.readText('/ws/dist/Comp.js');
    expect(comp).toContain("import './Other.js';");
    expect(comp).toContain("import './stale-AAAAAAAA.js';");
    expect(comp).toMatch(/from 'chunk-[A-Z2-7]{8}';/);
  });

  // A worker is loaded by URL, not imported: reported as an asset, it is not renamed, and the
  // entry's reference to it stays as written.
  it('keeps the name of a script reported as an asset, and updates its chunk imports', async () => {
    const io = createMemoryIo();
    const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } });
    const workerText = "import './chunk-AAAAAAAA.js';\n";
    const adapter = createFakeBuildAdapter({
      results: () => {
        io.setFile(
          '/ws/dist/Comp.js',
          "export * from './chunk-AAAAAAAA.js';\nnew Worker(new URL('./chunk-WORKER01.js', import.meta.url));\n"
        );
        io.setFile('/ws/dist/chunk-WORKER01.js', workerText);
        io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
        return [
          { fileName: '/ws/dist/Comp.js' },
          { fileName: '/ws/dist/chunk-WORKER01.js', kind: 'asset' as const },
          { fileName: '/ws/dist/chunk-AAAAAAAA.js' },
        ];
      },
    });

    const result = await published({ adapter, io }, config, makeFedOptions(), []);

    expect(result.outputFiles.map(f => f.fileName)).toContain('chunk-WORKER01.js');
    const [chunk] = result.outputFiles.filter(f => f.chunk);
    expect(io.readText('/ws/dist/chunk-WORKER01.js')).toBe(`import './${chunk!.fileName}';\n`);
    expect(chunk!.fileName).not.toBe('chunk-AAAAAAAA.js');
    expect(io.readText('/ws/dist/Comp.js')).toContain("new URL('./chunk-WORKER01.js'");
  });

  // `exclude` may empty a package.
  it('a package with no entry point builds nothing', async () => {
    const config = makeConfig();
    config.sharedMappings['@org/empty'] = {
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
      requiredVersion: '~1.0.0',
      entryPoints: {},
    };
    const { adapter, io } = inMemory();

    await bundleExposedAndMappingsCore({ adapter, io }, config, makeFedOptions(), []);

    expect(adapter.calls.setup).toHaveLength(0);
  });

  it('builds each mapping package in a bundle of its own', async () => {
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { '@org/a': './libs/a', '@org/b': './libs/b' },
      packages: {
        '@org/a': { singleton: true, strictVersion: false, build: 'package' },
      },
    });
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });

    const result = await published({ adapter, io }, config, makeFedOptions(), []);

    expect(adapter.calls.build.map(c => c.name)).toEqual([m('@org/a'), m('@org/b'), 'exposed']);
    expect(result.mappings.map(m => m.packageName)).toEqual(['@org/a', '@org/b']);
    for (const mapping of result.mappings) expect(mapping).not.toHaveProperty('bundle');
  });

  // The exposed bundle always splits, whatever the mappings set.
  it('sets up a mapping bundle with its own chunks and the exposed bundle with chunks on', async () => {
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { '@org/a': './libs/a', '@org/b': './libs/b' },
      packages: {
        '@org/a': { singleton: true, strictVersion: false, build: 'package', chunks: false },
      },
    });
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });

    await bundleExposedAndMappingsCore({ adapter, io }, config, makeFedOptions(), []);

    expect(adapter.calls.setup.map(c => [c.name, c.options.chunks])).toEqual([
      [m('@org/a'), false],
      [m('@org/b'), true],
      ['exposed', true],
    ]);
  });

  // A mapping that splits gets its chunks content-named and imported relatively.
  it('names the chunks of a mapping that splits', async () => {
    const io = createMemoryIo();
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { foo: './libs/foo' },
      packages: { foo: { singleton: true, strictVersion: false, chunks: true } },
    });
    const adapter = createFakeBuildAdapter({
      results: name => {
        if (name !== m('foo')) {
          io.setFile('/ws/dist/Comp.js', 'export {};\n');
          return [{ fileName: '/ws/dist/Comp.js' }];
        }
        io.setFile('/ws/dist/foo.js', "export * from './chunk-AAAAAAAA.js';\n");
        io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const m = 1;\n');
        return [{ fileName: '/ws/dist/foo.js' }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
      },
    });

    const result = await published({ adapter, io }, config, makeFedOptions(), []);

    expect(chunkFiles(result)).toEqual([expect.stringMatching(/^chunk-[A-Z2-7]{8}\.js$/)]);
    expect(io.readText('/ws/dist/foo.js')).toMatch(/from '\.\/chunk-[A-Z2-7]{8}\.js'/);
  });

  it('keeps a mapping chunk and an exposed chunk in separate bundles', async () => {
    const io = createMemoryIo();
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { foo: './libs/foo' },
    });
    // Adversarial fixture: a real bundler hashes a chunk's output bytes, so one name means one
    // set of bytes. Here both builds emit a differing chunk under one name, to pin that neither
    // build can reach into the other's output.
    const adapter = createFakeBuildAdapter({
      results: name => {
        const entry = name === m('foo') ? '/ws/dist/foo.js' : '/ws/dist/Comp.js';
        const body = name === m('foo') ? 'export const m = 1;\n' : 'export const e = 2;\n';
        io.setFile(entry, "export * from './chunk-AAAAAAAA.js';\n");
        io.setFile('/ws/dist/chunk-AAAAAAAA.js', body);
        return [{ fileName: entry }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
      },
    });

    const result = await published({ adapter, io }, config, makeFedOptions(), []);

    const mappingChunk = importedChunk(io, '/ws/dist/foo.js');
    const exposedChunk = importedChunk(io, '/ws/dist/Comp.js');
    expect(exposedChunk).not.toBe(mappingChunk);
    expect(io.readText(`/ws/dist/${mappingChunk}`)).toBe('export const m = 1;\n');
    expect(io.readText(`/ws/dist/${exposedChunk}`)).toBe('export const e = 2;\n');
    expect(chunkFiles(result)).toEqual([mappingChunk, exposedChunk].sort());
  });

  describe('output files (core#177)', () => {
    afterEach(() => vi.restoreAllMocks());

    // One mapping and one expose, each split into an entry and a chunk with source maps, as
    // esbuild emits them with `chunks` on.
    const chunkedFixture = (io: ReturnType<typeof createMemoryIo>) =>
      createFakeBuildAdapter({
        results: name => {
          const [entry, chunk] =
            name === m('foo') ? ['foo.js', 'chunk-MAPPING1.js'] : ['Comp.js', 'chunk-EXPOSED1.js'];
          io.setFile(`/ws/dist/${entry}`, `export * from './${chunk}';\n`);
          io.setFile(`/ws/dist/${entry}.map`, '{}');
          io.setFile(`/ws/dist/${chunk}`, `export const x = '${name}';\n`);
          io.setFile(`/ws/dist/${chunk}.map`, '{}');
          return [entry, `${entry}.map`, chunk, `${chunk}.map`].map(f => ({
            fileName: `/ws/dist/${f}`,
          }));
        },
      });

    const chunkedConfig = () =>
      makeConfig({
        exposes: { './Comp': { file: './src/comp.ts' } },
        sharedMappings: { foo: './libs/foo' },
        features: { ...makeConfig().features, integrityHashes: true },
      });

    const names = (files: { fileName: string }[] = []) => files.map(f => f.fileName).sort();
    const scripts = (files: { fileName: string }[] = []) =>
      names(files).filter(f => f.endsWith('.js'));

    it('reports mapping and exposed chunks among the written files', async () => {
      const io = createMemoryIo();

      const result = await published(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions(),
        []
      );

      const mappingChunk = importedChunk(io, '/ws/dist/foo.js');
      const exposedChunk = importedChunk(io, '/ws/dist/Comp.js');
      expect(names(result.outputFiles)).toEqual(
        [
          'Comp.js',
          'Comp.js.map',
          exposedChunk,
          `${exposedChunk}.map`,
          mappingChunk,
          `${mappingChunk}.map`,
          'foo.js',
          'foo.js.map',
        ].sort()
      );
      expect(result.outputFiles.every(f => f.platform === 'browser')).toBe(true);
    });

    it('hashes chunks into the integrity map', async () => {
      const io = createMemoryIo();

      const result = await published(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions(),
        []
      );

      expect(Object.keys(result.integrity!)).toEqual(expect.arrayContaining(chunkFiles(result)));
    });

    it('keeps the integrity keys equal to the written scripts', async () => {
      const io = createMemoryIo();

      const result = await published(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions(),
        []
      );

      expect(Object.keys(result.integrity!).sort()).toEqual(scripts(result.outputFiles));
    });

    it('lists the content-renamed chunks, not the bundler names', async () => {
      const io = createMemoryIo();

      const result = await published(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions(),
        []
      );

      const chunks = [importedChunk(io, '/ws/dist/foo.js'), importedChunk(io, '/ws/dist/Comp.js')];
      expect(scripts(result.outputFiles)).toEqual(['Comp.js', 'foo.js', ...chunks].sort());
      expect(names(result.outputFiles)).not.toContain('chunk-MAPPING1.js');
      // The renamed chunk carries its source map along.
      for (const chunk of chunks) expect(names(result.outputFiles)).toContain(`${chunk}.map`);
      expect(names(result.outputFiles).every(f => io.isFile(`/ws/dist/${f}`))).toBe(true);
    });

    // Records and integrity are built from the final names, after the chunks were renamed.
    it('names production entries <stem>.<hash>.js and publishes and hashes those names', async () => {
      const io = createMemoryIo();

      const result = await published(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions({ dev: false }),
        []
      );

      const [comp] = result.exposes.map(e => e.outFileName);
      const [foo] = entryFiles(result.mappings);
      expect([comp, foo]).toEqual([hashed('Comp'), hashed('foo')]);
      expect(io.exists('/ws/dist/Comp.js')).toBe(false);
      expect(io.readText(`/ws/dist/${comp}`)).toMatch(/\.\/chunk-[A-Z2-7]{8}\.js/);
      expect(names(result.outputFiles)).toEqual(expect.arrayContaining([comp, `${comp}.map`, foo]));
      expect(Object.keys(result.integrity!).sort()).toEqual(scripts(result.outputFiles));
      expect(result.integrity![comp!]).toBe(integrityForFileCore(io, `/ws/dist/${comp}`));
    });

    // A bundler writes `import("./b.js")` when exposed `./a` lazy-loads exposed `./b`: renamed
    // after its bytes, b must be imported under its new name, or the remote 404s.
    it.each([
      ['a dynamic import', "export const l = () => import('./b.js');\n", 'export {};\n'],
      ['a static import', "import './b.js';\n", 'export {};\n'],
      ['a re-export', "export * from './b.js';\n", 'export {};\n'],
      ['a cycle', "export const l = () => import('./b.js');\n", "import('./a.js');\n"],
    ])('points %s of another exposed entry at its production name', async (_, aText, bText) => {
      const io = createMemoryIo();
      const adapter = createFakeBuildAdapter({
        results: () => {
          io.setFile('/ws/dist/a.js', aText);
          io.setFile('/ws/dist/b.js', bText);
          return [{ fileName: '/ws/dist/a.js' }, { fileName: '/ws/dist/b.js' }];
        },
      });

      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        makeConfig({ exposes: { './a': { file: './src/a.ts' }, './b': { file: './src/b.ts' } } }),
        makeFedOptions({ dev: false }),
        []
      );

      const [a, b] = result.exposes.map(e => e.outFileName);
      expect([a, b]).toEqual([hashed('a'), hashed('b')]);
      expect(io.readText(`/ws/dist/${a}`)).toBe(aText.replace('./b.js', `./${b}`));
      expect(io.readText(`/ws/dist/${b}`)).toBe(bText.replace('./a.js', `./${a}`));
      expect(io.exists('/ws/dist/b.js')).toBe(false);
    });

    // A CSS import or a file-loader asset leaves a non-script output beside the chunks.
    it('lists an emitted asset but never publishes or hashes it', async () => {
      const io = createMemoryIo();
      const adapter = createFakeBuildAdapter({
        results: () => {
          io.setFile(
            '/ws/dist/Comp.js',
            "import './Comp.css';\nexport * from './chunk-AAAAAAAA.js';\n"
          );
          io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
          io.setFile('/ws/dist/Comp.css', '.a{}');
          return ['Comp.js', 'chunk-AAAAAAAA.js', 'Comp.css'].map(f => ({
            fileName: `/ws/dist/${f}`,
          }));
        },
      });

      const result = await published(
        { adapter, io },
        makeConfig({
          exposes: { './Comp': { file: './src/comp.ts' } },
          features: { ...makeConfig().features, integrityHashes: true },
        }),
        makeFedOptions(),
        []
      );

      expect(names(result.outputFiles)).toContain('Comp.css');
      expect(Object.keys(result.integrity!)).not.toContain('Comp.css');
      expect(io.readText('/ws/dist/Comp.css')).toBe('.a{}');
      expect(io.readText('/ws/dist/Comp.js')).toContain("import './Comp.css';");
    });

    // Each owner lists its own chunks once remoteEntry.json is assembled; a bundle lists none.
    it('returns no chunk list per bundle', async () => {
      const io = createMemoryIo();

      const result = await bundleExposedAndMappingsCore(
        { adapter: createFakeBuildAdapter({ io }), io },
        makeConfig({
          exposes: { './Comp': { file: './src/comp.ts' } },
        }),
        makeFedOptions(),
        []
      );

      expect(result).not.toHaveProperty('chunks');
    });

    // An outdir that is not cleaned between builds can still hold a map from an earlier build.
    it('lists a renamed chunk map only when the bundler emitted one', async () => {
      const io = createMemoryIo();
      const adapter = createFakeBuildAdapter({
        results: () => {
          io.setFile('/ws/dist/Comp.js', "export * from './chunk-AAAAAAAA.js';\n");
          io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
          return [{ fileName: '/ws/dist/Comp.js' }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
        },
      });
      const config = makeConfig({
        exposes: { './Comp': { file: './src/comp.ts' } },
      });
      await bundleExposedAndMappingsCore({ adapter, io }, config, makeFedOptions(), []);
      const chunk = importedChunk(io, '/ws/dist/Comp.js');
      io.setFile(`/ws/dist/${chunk}.map`, '{}');

      const result = await published({ adapter, io }, config, makeFedOptions(), []);

      expect(names(result.outputFiles)).toEqual(['Comp.js', chunk].sort());
    });

    it('reports file names inside an absolute output path', async () => {
      const io = createMemoryIo();
      const adapter = createFakeBuildAdapter({
        io,
        results: [{ fileName: '/out/dist/Comp.js' }, { fileName: '/out/dist/chunk-AAAAAAAA.js' }],
      });

      const result = await published(
        { adapter, io },
        makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } }),
        makeFedOptions({ outputPath: '/out/dist' }),
        []
      );

      expect(names(result.outputFiles)).toEqual([
        'Comp.js',
        expect.stringMatching(/^chunk-[A-Z2-7]{8}\.js$/),
      ]);
    });

    // A name relative to outdir would fail with a bare ENOENT in the chunk rewrite.
    it('rejects a relative fileName from the adapter', async () => {
      const io = createMemoryIo()
        .setFile('/ws/dist/Comp.js', "export * from './chunk-AAAAAAAA.js';\n")
        .setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
      const adapter = createFakeBuildAdapter({
        results: [{ fileName: 'Comp.js' }, { fileName: 'chunk-AAAAAAAA.js' }],
      });
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);

      await expect(
        bundleExposedAndMappingsCore(
          { adapter, io },
          makeConfig({
            exposes: { './Comp': { file: './src/comp.ts' } },
            features: { ...makeConfig().features, integrityHashes: true },
          }),
          makeFedOptions(),
          []
        )
      ).rejects.toThrow("NFBuildAdapter.build returned a relative fileName 'Comp.js'");
    });

    const chunkedComp = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
    });

    // A chunk in assets/ would be renamed there and published under `chunks` by a name that is not
    // in the output folder.
    it('rejects a chunk written into a subfolder of outdir', async () => {
      const io = createMemoryIo()
        .setFile('/ws/dist/Comp.js', "export * from './assets/chunk-AAAAAAAA.js';\n")
        .setFile('/ws/dist/assets/chunk-AAAAAAAA.js', 'export const a = 1;\n');
      const adapter = createFakeBuildAdapter({
        results: [
          { fileName: '/ws/dist/Comp.js' },
          { fileName: '/ws/dist/assets/chunk-AAAAAAAA.js' },
        ],
      });

      await expect(
        bundleExposedAndMappingsCore({ adapter, io }, chunkedComp, makeFedOptions(), [])
      ).rejects.toThrow(
        "NFBuildAdapter.build returned '/ws/dist/assets/chunk-AAAAAAAA.js', missing from outdir '/ws/dist'"
      );
    });

    // An adapter may skip re-emitting an unchanged chunk but still report it; core already renamed
    // it by content, so the rewrite would fail with a bare ENOENT.
    it('rejects a rebuild that reports a chunk it did not write', async () => {
      const io = createMemoryIo();
      let builds = 0;
      const adapter = createFakeBuildAdapter({
        inputs: () => ['/ws/src/comp.ts'],
        results: () => {
          if (builds++ === 0) {
            io.setFile('/ws/dist/Comp.js', "export * from './chunk-AAAAAAAA.js';\n");
            io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
          }
          return [{ fileName: '/ws/dist/Comp.js' }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
        },
      });
      const fedOptions = makeFedOptions();

      await bundleExposedAndMappingsCore({ adapter, io }, chunkedComp, fedOptions, []);
      await expect(
        bundleExposedAndMappingsCore(
          { adapter, io },
          chunkedComp,
          fedOptions,
          [],
          ['/ws/src/comp.ts']
        )
      ).rejects.toThrow(
        "NFBuildAdapter.build returned '/ws/dist/chunk-AAAAAAAA.js', missing from outdir '/ws/dist'"
      );
    });
  });

  it('skips setup and forwards modifiedFiles on a rebuild', async () => {
    const adapter = createFakeBuildAdapter({ inputs: () => ['/ws/src/x.ts'] });
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { '@org/a': './libs/a' },
    });
    const fedOptions = makeFedOptions();

    // The full build sets the contexts up; the fake, like a real adapter, rejects a build without one.
    await bundleExposedAndMappingsCore(onDisk(adapter), config, fedOptions, []);
    await bundleExposedAndMappingsCore(onDisk(adapter), config, fedOptions, [], ['/ws/src/x.ts']);

    expect(adapter.calls.setup).toHaveLength(2);
    expect(adapter.calls.build.slice(2).map(call => call.modifiedFiles)).toEqual([
      ['/ws/src/x.ts'],
      ['/ws/src/x.ts'],
    ]);
  });

  it('a later full build sets up again and leaves modifiedFiles out, an empty list does not', async () => {
    const adapter = createFakeBuildAdapter({
      results: [{ fileName: '/ws/dist/Comp.js' }],
      inputs: () => ['/ws/src/x.ts'],
    });
    const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } });
    const fedOptions = makeFedOptions();
    const build = (modifiedFiles?: string[]) =>
      bundleExposedAndMappingsCore(onDisk(adapter), config, fedOptions, [], modifiedFiles);

    await build();
    fedOptions.federationCache.unfinished = ['exposed'];
    await build([]);
    expect(adapter.calls.setup).toHaveLength(1);
    await build();

    expect(adapter.calls.setup).toHaveLength(2);
    expect(adapter.calls.build.map(call => call.modifiedFiles)).toEqual([undefined, [], undefined]);
  });

  // One resolver per cache, which normalize creates on every init, and one session per run.
  describe('the mapping resolver', () => {
    const mapped = () =>
      makeConfig({
        exposes: { './Comp': { file: './src/comp.ts' } },
        sharedMappings: { '@org/a': '/ws/libs/a/index.ts', '@org/b': '/ws/libs/b/index.ts' },
        packages: {
          '@org/b': { singleton: true, strictVersion: false, build: 'package' },
        },
      });

    // Each its own, so a decision is recorded for the bundle that asked it.
    it('hands every mapping and exposed bundle a resolver of its own', async () => {
      const adapter = createFakeBuildAdapter();
      const fedOptions = makeFedOptions();

      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, []);

      const resolvers = adapter.calls.setup.map(c => c.options.resolveMappingImport);
      expect(adapter.calls.setup.map(c => c.options.kind)).toEqual([
        'mapping',
        'mapping',
        'exposed',
      ]);
      expect(resolvers[0]).toBeTypeOf('function');
      expect(new Set(resolvers).size).toBe(3);
      expect(resolvers).not.toContain(fedOptions.federationCache.mappingResolver);
    });

    it('passes none when nothing is mapped', async () => {
      const adapter = createFakeBuildAdapter();
      const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } });
      const fedOptions = makeFedOptions();

      await bundleExposedAndMappingsCore(onDisk(adapter), config, fedOptions, []);

      expect(adapter.calls.setup[0]!.options.resolveMappingImport).toBeUndefined();
      expect(fedOptions.federationCache.mappingResolver).toBeUndefined();
    });

    it('keeps the resolver on a rebuild and starts its session anew on every run', async () => {
      const adapter = createFakeBuildAdapter();
      const fedOptions = makeFedOptions();
      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, []);
      const resolver = fedOptions.federationCache.mappingResolver!;
      const reset = vi.spyOn(resolver, 'reset');

      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, [], ['/ws/x.ts']);
      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, [], ['/ws/x.ts']);

      expect(fedOptions.federationCache.mappingResolver).toBe(resolver);
      expect(reset).toHaveBeenCalledTimes(2);
    });

    // A full build sets every context up again; its session still starts anew. The cache, and with
    // it the resolver, is new on every init.
    it('keeps the resolver on a later full build, reset', async () => {
      const adapter = createFakeBuildAdapter();
      const fedOptions = makeFedOptions();

      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, []);
      const resolver = fedOptions.federationCache.mappingResolver!;
      const reset = vi.spyOn(resolver, 'reset');
      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, []);

      expect(fedOptions.federationCache.mappingResolver).toBe(resolver);
      expect(reset).toHaveBeenCalledOnce();
    });

    // A compiler leaves out `export { K } from '../a/k'` once K is only a type, also when nobody
    // edited the file that says it.
    it('builds a library only once more for an import it stopped asking about', async () => {
      const [k, b] = ['/ws/libs/a/k.ts', '/ws/libs/b/index.ts'];
      const io = createMemoryIo()
        .setFile('/ws/libs/a/index.ts', `export { K } from './k';`)
        .setFile(k, 'export class K {}')
        .setFile(b, `export { K } from '../a/k';`);
      const fake = createFakeBuildAdapter({ io, inputs: () => [b] });
      const adapter: NFBuildAdapter = {
        ...fake,
        async build(name, opts) {
          const { options } = fake.calls.setup.find(call => call.name === name)!;
          if (name === m('@org/b') && !opts?.modifiedFiles) options.resolveMappingImport!(k, b);
          return fake.build(name, opts);
        },
      };
      const federationCache = { cachePath: '/cache', analyzer: standInAnalyzer(io) };
      const fedOptions = makeFedOptions({ federationCache });
      const run = (modifiedFiles?: string[]) =>
        bundleExposedAndMappingsCore({ adapter, io }, mapped(), fedOptions, [], modifiedFiles);
      await run();

      io.setFile(k, 'export interface K {}');
      await run([]);
      await run([]);

      expect(fake.calls.build.slice(3)).toEqual([{ name: m('@org/b'), modifiedFiles: [b] }]);
    });
  });

  it('throws before invoking the adapter when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = createFakeBuildAdapter();

    await expect(
      bundleExposedAndMappingsCore(
        onDisk(adapter),
        makeConfig(),
        makeFedOptions(),
        [],
        undefined,
        controller.signal
      )
    ).rejects.toThrow(/Aborted before bundling/);
    expect(adapter.calls.build).toHaveLength(0);
  });
});

// Pins the mapping output without declared packages (core#198): such a config
// must keep these bundles, `bundle` fields and published records.
describe('mapping output without declared packages', () => {
  const cfg = { singleton: true, strictVersion: false };
  // Shaped like discussion #176: domain-named libraries, a library next to its own secondary, a
  // `*` key, and a library whose entries are two packages (`@org/b` declared, `@org/b/extra` not).
  const config = () =>
    makeConfig({
      sharedMappings: {
        '@shared/components/table': './libs/components/table',
        '@shared/components/collapse': './libs/components/collapse',
        '@org/lib': './libs/lib',
        '@org/lib/testing': './libs/lib/testing',
        '@org/b': './libs/b',
        '@org/b/extra': './libs/b/extra',
        '@org/c/x': './libs/c/x',
        '@org/c/y': './libs/c/y',
      },
      packages: {
        '@org/b': { ...cfg, build: 'package', entries: { '@org/b': './libs/b' } },
        '@org/c/*': { ...cfg, build: 'package' },
      },
    });

  async function build() {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });
    const fedOptions = makeFedOptions({ dev: false });
    const artifactInfo = await bundleExposedAndMappingsCore(
      { adapter, io },
      config(),
      fedOptions,
      []
    );
    const info = assembleFederationInfo(config(), { ...fedOptions, adapter }, artifactInfo);
    return { adapter, artifactInfo, info };
  }

  it('plans the bundles', async () => {
    const { adapter } = await build();

    expect(
      adapter.calls.setup.map(c => [
        c.name,
        c.options.chunks,
        c.options.entryPoints.map(ep => ep.outName),
      ])
    ).toEqual([
      [m('@shared/components/table'), true, ['_shared_components_table.js']],
      [m('@shared/components/collapse'), true, ['_shared_components_collapse.js']],
      [m('@org/lib'), true, ['_org_lib.js']],
      [m('@org/lib/testing'), true, ['_org_lib_testing.js']],
      [m('@org/b'), true, ['_org_b.js']],
      [m('@org/b/extra'), true, ['_org_b_extra.js']],
      [m('@org/c/x'), true, ['_org_c_x.js']],
      [m('@org/c/y'), true, ['_org_c_y.js']],
    ]);
  });

  // Without a declaration every mapping is a package of its own, whatever its name or bundle, and
  // the bundle stays off the wire.
  it('publishes one record per mapping', async () => {
    const { info } = await build();

    expect(info.shared.map(s => [s.packageName, Object.keys(s.entries)])).toEqual([
      ['@shared/components/table', ['@shared/components/table']],
      ['@shared/components/collapse', ['@shared/components/collapse']],
      ['@org/lib', ['@org/lib']],
      ['@org/lib/testing', ['@org/lib/testing']],
      ['@org/b', ['@org/b']],
      ['@org/b/extra', ['@org/b/extra']],
      ['@org/c/x', ['@org/c/x']],
      ['@org/c/y', ['@org/c/y']],
    ]);
    for (const record of info.shared) expect(record).not.toHaveProperty('bundle');
  });
});

// Without a .package() declaration every mapping is a package of its own, so mappings that share an
// npm-style name never take each other's config or version.
describe('mapping output for undeclared mappings that differ', () => {
  afterEach(() => vi.restoreAllMocks());

  async function build(cfg: NormalizedFederationConfig, io = createMemoryIo()) {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const adapter = createFakeBuildAdapter({ io });
    const fedOptions = makeFedOptions({ dev: false, workspaceRoot: '/ws' });
    const artifactInfo = await bundleExposedAndMappingsCore({ adapter, io }, cfg, fedOptions, []);
    const info = assembleFederationInfo(cfg, { ...fedOptions, adapter }, artifactInfo);
    return { info, warn };
  }

  it('publishes each at the version of its own library', async () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/ui/table/package.json', JSON.stringify({ version: '1.2.3' }))
      .setFile('/ws/libs/ui/table/index.ts', '')
      .setFile('/ws/libs/ui/button/package.json', JSON.stringify({ version: '2.0.0' }))
      .setFile('/ws/libs/ui/button/index.ts', '');
    const { info, warn } = await build(
      makeConfig({
        sharedMappings: {
          '@org/ui/table': '/ws/libs/ui/table/index.ts',
          '@org/ui/button': '/ws/libs/ui/button/index.ts',
        },
        versions: { io, workspaceRoot: '/ws' },
      }),
      io
    );

    expect(info.shared.map(s => [s.packageName, s.version, Object.keys(s.entries)])).toEqual([
      ['@org/ui/table', '1.2.3', ['@org/ui/table']],
      ['@org/ui/button', '2.0.0', ['@org/ui/button']],
    ]);
    expect(warn).not.toHaveBeenCalled();
  });
});

// End to end through bundling and remoteEntry.json assembly; `@org/lib` is #213's Nx layout, an
// exact tsconfig key per entry point joined by one declaration.
describe('mapping output with declared packages', () => {
  const pkg = { singleton: true, strictVersion: false };
  const config = () =>
    makeConfig({
      sharedMappings: {
        '@shared/components/table': './libs/components/table',
        '@shared/components/collapse': './libs/components/collapse',
        '@org/lib': './libs/lib',
        '@org/lib/testing': './libs/lib/testing',
        '@org/library': './libs/library',
      },
      packages: {
        '@shared/components/table': pkg,
        '@shared/components/collapse': pkg,
        '@org/lib': pkg,
        '@org/library': pkg,
      },
    });

  async function build() {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });
    const fedOptions = makeFedOptions({ dev: false });
    const cfg = config();
    const artifactInfo = await bundleExposedAndMappingsCore({ adapter, io }, cfg, fedOptions, []);
    return { adapter, info: assembleFederationInfo(cfg, { ...fedOptions, adapter }, artifactInfo) };
  }

  it('builds each package in a bundle of its own', async () => {
    const { adapter } = await build();

    expect(
      adapter.calls.setup.map(c => [
        c.name,
        c.options.chunks,
        c.options.entryPoints.map(ep => ep.outName),
      ])
    ).toEqual([
      [m('@shared/components/table'), true, ['_shared_components_table.js']],
      [m('@shared/components/collapse'), true, ['_shared_components_collapse.js']],
      [m('@org/lib'), true, ['_org_lib.js', '_org_lib_testing.js']],
      [m('@org/library'), true, ['_org_library.js']],
    ]);
  });

  it('publishes one record per declared package', async () => {
    const { info } = await build();

    expect(info.shared.map(s => [s.packageName, s.entries])).toEqual([
      [
        '@shared/components/table',
        { '@shared/components/table': hashed('_shared_components_table') },
      ],
      [
        '@shared/components/collapse',
        { '@shared/components/collapse': hashed('_shared_components_collapse') },
      ],
      [
        '@org/lib',
        { '@org/lib': hashed('_org_lib'), '@org/lib/testing': hashed('_org_lib_testing') },
      ],
      ['@org/library', { '@org/library': hashed('_org_library') }],
    ]);
  });

  it.each([{ build: 'all' as const }, { build: 'pool' as const, pool: 'p' }])(
    'publishes a record per package of one bundle, each with its own config: %j',
    async cfg => {
      const io = createMemoryIo();
      const adapter = createFakeBuildAdapter({ io });
      const fedOptions = makeFedOptions({ dev: false });
      const config = makeConfig({
        sharedMappings: { '@org/a': './libs/a', '@org/b': './libs/b' },
        packages: {
          '@org/a': { ...cfg, version: '1.0.0' },
          '@org/b': { ...cfg, version: '2.0.0', singleton: false },
        },
      });
      const artifacts = await bundleExposedAndMappingsCore({ adapter, io }, config, fedOptions, []);
      const info = assembleFederationInfo(config, { ...fedOptions, adapter }, artifacts);

      expect(adapter.calls.setup.map(c => c.options.entryPoints.length)).toEqual([2]);
      const pool = cfg.pool && { pool: cfg.pool };
      const common = { strictVersion: true, ...pool };
      expect(info.shared).toEqual([
        {
          ...{ ...common, packageName: '@org/a', version: '1.0.0', requiredVersion: '~1.0.0' },
          ...{ singleton: true, entries: { '@org/a': hashed('_org_a') } },
        },
        {
          ...{ ...common, packageName: '@org/b', version: '2.0.0', requiredVersion: '~2.0.0' },
          ...{ singleton: false, entries: { '@org/b': hashed('_org_b') } },
        },
      ]);
    }
  );

  // The user clustered the libraries into one package, so it publishes one version: normalize reads
  // it once, from the source entry.
  describe('versions', () => {
    afterEach(() => vi.restoreAllMocks());

    async function buildVersions(testingPackageJson: string) {
      const io = createMemoryIo()
        .setFile('/ws/libs/lib/package.json', JSON.stringify({ version: '1.0.0' }))
        .setFile('/ws/libs/lib/index.ts', '')
        .setFile('/ws/libs/lib/testing/package.json', testingPackageJson)
        .setFile('/ws/libs/lib/testing/index.ts', '');
      const adapter = createFakeBuildAdapter({ io });
      const cfg = makeConfig({
        sharedMappings: {
          '@org/lib': '/ws/libs/lib/index.ts',
          '@org/lib/testing': '/ws/libs/lib/testing/index.ts',
        },
        packages: { '@org/lib': pkg },
        versions: { io, workspaceRoot: '/ws' },
      });
      const fedOptions = makeFedOptions({ dev: false, workspaceRoot: '/ws' });
      const run = bundleExposedAndMappingsCore({ adapter, io }, cfg, fedOptions, []);
      return { adapter, run, cfg, fedOptions };
    }

    it('publishes one record at the first library version, without a throw or warning', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const { adapter, run, cfg, fedOptions } = await buildVersions(
        JSON.stringify({ version: '2.0.0' })
      );

      const info = assembleFederationInfo(cfg, { ...fedOptions, adapter }, await run);

      expect(adapter.calls.setup).toHaveLength(1);
      expect(
        info.shared.map(s => [s.packageName, s.requiredVersion, s.version, s.entries])
      ).toEqual([
        [
          '@org/lib',
          '~1.0.0',
          '1.0.0',
          { '@org/lib': hashed('_org_lib'), '@org/lib/testing': hashed('_org_lib_testing') },
        ],
      ]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('builds a declared package whose entry points agree', async () => {
      const { run } = await buildVersions(JSON.stringify({ version: '1.0.0' }));
      await expect(run).resolves.toBeDefined();
    });

    // Normalize reads the version from the package's source entry only.
    it('never reads the package.json of another library in the package', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const { run } = await buildVersions('{ not json');
      await run;

      expect(warn).not.toHaveBeenCalled();
    });
  });
});

// Type-level rows: `pnpm typecheck` enforces them; vitest only runs empty bodies.
describe('per-bundle options types', () => {
  it('hold what one bundle needs and nothing else', () => {
    expectTypeOf<keyof NFBundleOptions>().toEqualTypeOf<
      | 'kind'
      | 'entryPoints'
      | 'bareImports'
      | 'resolveMappingImport'
      | 'outdir'
      | 'chunks'
      | 'platform'
    >();
    expectTypeOf<keyof EntryPoint>().toEqualTypeOf<'fileName' | 'outName'>();
    expectTypeOf<NFBundleOptions['bareImports']>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<NFBundleOptions['platform']>().toEqualTypeOf<'browser' | 'node' | undefined>();
    expectTypeOf<Parameters<NFBuildAdapter['setup']>[1]>().toEqualTypeOf<NFBundleOptions>();
  });

  // Core owns the resolver's lifetime, so the adapter's type has no reset().
  it('pass the mapping resolver as a call signature only', () => {
    expectTypeOf<NFBundleOptions['resolveMappingImport']>().toEqualTypeOf<
      MappingImportResolver | undefined
    >();
    expectTypeOf<MappingImportResolver>().toEqualTypeOf<
      (importedFile: string, importerFile: string) => string | null
    >();
    expectTypeOf<MappingImportResolver>().not.toHaveProperty('reset');
  });

  // The adapter holds compile context and its bundler cache; core's cache is its own.
  it('drop the run facts, the deprecated flags, the mapped paths and the cache', () => {
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('tsConfigPath');
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('dev');
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('watch');
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('mappedPaths');
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('isMappingOrExposed');
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('optimizedMappings');
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('cache');
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('bundlerCache');
    // Core names every file by content itself.
    expectTypeOf<NFBundleOptions>().not.toHaveProperty('hash');
    expectTypeOf<EntryPoint>().not.toHaveProperty('key');
  });

  // The old name has no alias: an adapter that still sets it fails at registration.
  it('require sharedCacheKey and drop externalsCacheKey', () => {
    expectTypeOf<NFBuildAdapter['sharedCacheKey']>().toEqualTypeOf<SharedCacheKey>();
    expectTypeOf<NFBuildAdapter>().not.toHaveProperty('externalsCacheKey');
  });
});
