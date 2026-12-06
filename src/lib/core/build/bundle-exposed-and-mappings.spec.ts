import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as path from 'path';

import { bundleExposedAndMappingsCore } from './bundle-exposed-and-mappings.js';
import { getMappingVersionCore } from './mapping-record.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { createFakeBuildAdapter } from './__test-helpers__/fake-build-adapter.js';
import { prepareSkipList } from '../../config/default-skip-list.js';
import { logger } from '../../utils/logger.js';
import { integrityForFileCore } from '../../utils/hash.js';
import { assembleFederationInfo } from './assemble-federation-info.js';
import type {
  DeclaredFederationConfig,
  NormalizedFederationConfig,
  NormalizedMappingConfig,
  ResolvedMappingPackages,
} from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { ArtifactInfo } from '../../domain/core/federation-info.contract.js';
import type {
  EntryPoint,
  ExternalsCacheKey,
  MappingImportResolver,
  NFBuildAdapter,
  NFBuildAdapterOptions,
  NFBundleOptions,
  SharedCacheKey,
} from '../../domain/core/build-adapter.contract.js';
import { typescriptInstances } from '../../typescript/__test-helpers__/typescript-providers.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';

// The chunk files a build wrote: every script that is not an entry.
const chunkFiles = ({ outputFiles = [], exposes, mappings }: ArtifactInfo) => {
  const entries = new Set([...exposes, ...mappings].map(e => e.outFileName));
  return outputFiles
    .map(f => f.fileName)
    .filter(f => f.endsWith('.js') && !entries.has(f))
    .sort();
};

// The chunk an entry imports, by the file name its `@nf-internal` import stands for.
const importedChunk = (io: ReturnType<typeof createMemoryIo>, entryFile: string) =>
  /@nf-internal\/(chunk-[A-Z2-7]{8})/.exec(io.readText(entryFile))![1] + '.js';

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

describe('getMappingVersionCore', () => {
  it('returns the version from the nearest package.json walking up', () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', JSON.stringify({ version: '1.2.3' }))
      .setFile('/ws/libs/shared/src/lib/index.ts', '');
    expect(getMappingVersionCore(io, '/ws/libs/shared/src/lib/index.ts', '/ws')).toBe('1.2.3');
  });

  it('returns the version when package.json sits next to the entry file', () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', JSON.stringify({ version: '4.5.6' }))
      .setFile('/ws/libs/shared/index.ts', '');
    expect(getMappingVersionCore(io, '/ws/libs/shared/index.ts', '/ws')).toBe('4.5.6');
  });

  it('falls back to the workspace package.json when no closer one is found', () => {
    const io = createMemoryIo()
      .setFile('/ws/package.json', JSON.stringify({ version: '9.9.9' }))
      .setFile('/ws/libs/shared/src/lib/index.ts', '');
    expect(getMappingVersionCore(io, '/ws/libs/shared/src/lib/index.ts', '/ws')).toBe('9.9.9');
  });

  it('skips a package.json without a version and keeps walking up', () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', JSON.stringify({ name: 'shared' }))
      .setFile('/ws/package.json', JSON.stringify({ version: '7.0.0' }))
      .setFile('/ws/libs/shared/src/index.ts', '');
    expect(getMappingVersionCore(io, '/ws/libs/shared/src/index.ts', '/ws')).toBe('7.0.0');
  });

  it('returns "" when no package.json exists at or above the entry', () => {
    const io = createMemoryIo().setFile('/ws/libs/shared/src/index.ts', '');
    expect(getMappingVersionCore(io, '/ws/libs/shared/src/index.ts', '/ws')).toBe('');
  });

  it('does not walk above workspaceRoot', () => {
    const io = createMemoryIo()
      .setFile('/outer/package.json', JSON.stringify({ version: 'should-not-be-used' }))
      .setFile('/outer/ws/libs/shared/src/index.ts', '');
    expect(getMappingVersionCore(io, '/outer/ws/libs/shared/src/index.ts', '/outer/ws')).toBe('');
  });

  it('warns and returns "" when a present package.json is malformed', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', '{ not json')
      .setFile('/ws/libs/shared/src/index.ts', '');
    expect(getMappingVersionCore(io, '/ws/libs/shared/src/index.ts', '/ws')).toBe('');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to parse'));
  });
});

type MappingFixture = Partial<
  Pick<DeclaredFederationConfig, 'sharedMappingsConfig' | 'sharedMappingPackages'>
> & { sharedMappings?: ImportToPath };

// For a spec's config builder: takes the selection and tables as a fixture writes them.
function withMappingEntries<T extends Pick<NormalizedFederationConfig, 'features'>>({
  sharedMappings = {},
  sharedMappingsConfig,
  sharedMappingPackages,
  ...config
}: T & MappingFixture): Omit<T, keyof MappingFixture> & {
  sharedMappings: ResolvedMappingPackages;
} {
  return {
    ...config,
    sharedMappings: mappingPackages(
      sharedMappings,
      { sharedMappingsConfig, sharedMappingPackages },
      config.features.mappingVersion
    ),
  };
}

type ConfigOverrides = Partial<Omit<NormalizedFederationConfig, 'sharedMappings'>> & MappingFixture;

function makeConfig(overrides: ConfigOverrides = {}): NormalizedFederationConfig {
  return withMappingEntries({
    name: 'app',
    exposes: {},
    shared: {},
    skip: prepareSkipList([]),
    chunks: false,
    externals: [],
    chunkNames: { importPrefix: '@nf-internal', filePrefix: 'chunk-' },
    features: {
      mappingVersion: false,
      ignoreUnusedDeps: false,
      denseChunking: true,
      denseExternals: true,
      integrityHashes: false,
      strictImports: false,
    },
    ...overrides,
  });
}

function makeFedOptions(
  overrides: Partial<NormalizedFederationOptions> = {}
): NormalizedFederationOptions {
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    federationConfig: 'federation.config.js',
    tsConfig: 'tsconfig.json',
    dev: true,
    federationCache: { shared: [], cachePath: '/cache', ...typescriptInstances(nodeIo) },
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

    const result = await bundleExposedAndMappingsCore(onDisk(adapter), config, makeFedOptions(), [
      'rxjs',
    ]);

    expect(result.exposes).toEqual([
      expect.objectContaining({ key: './Comp', outFileName: 'Comp.js' }),
    ]);
    expect(result.mappings).toEqual([
      expect.objectContaining({ packageName: 'foo', outFileName: 'foo.js' }),
    ]);
    expect(adapter.calls.setup.map(c => [c.name, c.options.kind])).toEqual([
      ['mapping-bundle', 'mapping'],
      ['mapping-or-exposed', 'exposed'],
    ]);
    expect(adapter.calls.build.map(c => c.name)).toEqual(['mapping-bundle', 'mapping-or-exposed']);
  });

  // Pins what each bundle's setup receives when no mapping sets chunks: the global value, for
  // every bundle.
  it.each([true, false])(
    'sets up every bundle with the global chunks setting (%s)',
    async chunks => {
      const config = makeConfig({
        chunks,
        exposes: { './Comp': { file: './src/comp.ts' } },
        sharedMappings: {
          '@org/a': './libs/a',
          '@org/b': './libs/b',
          '@org/c/x': './libs/c/x',
          '@org/c/y': './libs/c/y',
        },
        sharedMappingsConfig: {
          '@org/b': { singleton: true, strictVersion: false, build: 'separate' },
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
        { name: 'mapping-bundle', chunks, entryPoints: ['_org_a.js'] },
        { name: 'mapping-org_b', chunks, entryPoints: ['_org_b.js'] },
        { name: 'mapping-org_c', chunks, entryPoints: ['_org_c_x.js', '_org_c_y.js'] },
        { name: 'mapping-or-exposed', chunks, entryPoints: ['Comp.js'] },
      ]);
    }
  );

  // core#196: output names keep only [A-Za-z0-9_], and a disk may ignore case, so two entries once
  // shared one file: a dev build served one for both, and a bundle holding both failed.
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
      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        makeConfig(overrides),
        makeFedOptions({ dev }),
        []
      );
      const files = [...result.exposes, ...result.mappings].map(e => e.outFileName);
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
          sharedMappingsConfig: { '@org/a-b/x': pkg, '@org/a/b-x': pkg },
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

  // Every bundle, split or not, and every output, assets included.
  it.each([false, true])(
    'throws on a reported asset missing from outdir (chunks: %s)',
    async chunks => {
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
          makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } }, chunks }),
          makeFedOptions(),
          []
        )
      ).rejects.toThrow("NFBuildAdapter.build returned '/ws/dist/Comp.css', missing from outdir");
    }
  );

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

      await bundleExposedAndMappingsCore(onDisk(adapter), config(), fedOptions, []);
      expect(fedOptions.federationCache.bundleInputs).toEqual({
        'mapping-bundle': ['/ws/mapping-bundle/0.ts', '/ws/libs/shared.ts'],
        'mapping-or-exposed': ['/ws/mapping-or-exposed/0.ts', '/ws/libs/shared.ts'],
      });

      round = 1;
      await bundleExposedAndMappingsCore(onDisk(adapter), config(), fedOptions, [], ['/ws/x.ts']);
      expect(fedOptions.federationCache.bundleInputs).toEqual({
        'mapping-bundle': ['/ws/mapping-bundle/1.ts', '/ws/libs/shared.ts'],
        'mapping-or-exposed': ['/ws/mapping-or-exposed/1.ts', '/ws/libs/shared.ts'],
      });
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
        expect.stringContaining("reported no inputs for 'mapping-bundle'"),
        expect.stringContaining("reported no inputs for 'mapping-or-exposed'"),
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

    expect(adapter.calls.setup.map(c => c.name)).toEqual(['mapping-or-exposed']);
  });

  // core#156: a bare outputPath reached the adapter as-is and was resolved against cwd, so
  // exposed modules and mappings landed apart from remoteEntry.json.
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

  // A relative expose was handed over as-is, and the esbuild adapter resolved it against cwd,
  // so a build run from outside the workspace could not find its exposed modules.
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

  // path.join would have nested it: /ws/abs/src/comp.ts.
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

    // Both published adapters emit `path.parse(outName).name`, so './a/Cmp' and './b/Cmp' wrote one
    // file: the dev build failed, and a hashed build found no result for the second.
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

  // mappingVersion is off in makeConfig, so this is the un-annotated baseline: no version
  // is detected and requiredVersion stays empty.
  it('emits the pre-existing defaults for an un-annotated mapping', async () => {
    const config = makeConfig({ sharedMappings: { foo: './libs/foo' } });

    const result = await bundleExposedAndMappingsCore(
      inMemory(),
      config,
      makeFedOptions({ dev: false }),
      []
    );

    expect(result.mappings[0]).toEqual({
      packageName: 'foo',
      outFileName: hashed('foo'),
      requiredVersion: '',
      singleton: true,
      strictVersion: false,
      version: '',
      dev: undefined,
    });
  });

  it('applies a configured mapping override', async () => {
    const config = makeConfig({
      sharedMappings: { foo: './libs/foo' },
      sharedMappingsConfig: {
        foo: {
          singleton: false,
          strictVersion: true,
          version: '2.1.0',
          shareScope: 'custom',
          pool: 'p1',
        },
      },
    });

    const result = await bundleExposedAndMappingsCore(
      inMemory(),
      config,
      makeFedOptions({ dev: false }),
      []
    );

    expect(result.mappings[0]).toMatchObject({
      packageName: 'foo',
      singleton: false,
      strictVersion: true,
      version: '2.1.0',
      // derived from the explicit version, since requiredVersion was not set
      requiredVersion: '~2.1.0',
      shareScope: 'custom',
      pool: 'p1',
    });
  });

  // Each record is the specifier's own: keyed by file, both would carry one package's config.
  it('gives two specifiers on one file in different packages their own output and config', async () => {
    const config = makeConfig({
      sharedMappings: { '@org/ui': './libs/ui/index.ts', '@legacy/ui': './libs/ui/index.ts' },
      sharedMappingsConfig: {
        '@legacy/ui': { singleton: false, strictVersion: false, pool: 'legacy' },
        '@org/ui': { singleton: true, strictVersion: true },
      },
    });
    const adapter = createFakeBuildAdapter();

    const result = await bundleExposedAndMappingsCore(
      onDisk(adapter),
      config,
      makeFedOptions(),
      []
    );

    expect(adapter.calls.setup[0]!.options.entryPoints).toEqual([
      { fileName: './libs/ui/index.ts', outName: '_legacy_ui.js' },
      { fileName: './libs/ui/index.ts', outName: '_org_ui.js' },
    ]);
    expect(
      result.mappings.map(({ packageName, outFileName, singleton, strictVersion, pool }) => ({
        packageName,
        outFileName,
        singleton,
        strictVersion,
        pool,
      }))
    ).toEqual([
      {
        packageName: '@org/ui',
        outFileName: '_org_ui.js',
        singleton: true,
        strictVersion: true,
        pool: undefined,
      },
      {
        packageName: '@legacy/ui',
        outFileName: '_legacy_ui.js',
        singleton: false,
        strictVersion: false,
        pool: 'legacy',
      },
    ]);
  });

  it('lets an explicit requiredVersion win over the derived one', async () => {
    const config = makeConfig({
      sharedMappings: { foo: './libs/foo' },
      sharedMappingsConfig: {
        foo: { singleton: true, strictVersion: true, version: '2.1.0', requiredVersion: '^2.0.0' },
      },
    });

    const result = await bundleExposedAndMappingsCore(
      inMemory(),
      config,
      makeFedOptions({ dev: false }),
      []
    );

    expect(result.mappings[0]).toMatchObject({ requiredVersion: '^2.0.0', version: '2.1.0' });
  });

  describe('requiredVersion as a range format', () => {
    async function mappingFor(cfg: Partial<NormalizedMappingConfig>) {
      const config = makeConfig({
        sharedMappings: { foo: './libs/foo' },
        sharedMappingsConfig: { foo: { singleton: true, strictVersion: true, ...cfg } },
      });

      const result = await bundleExposedAndMappingsCore(
        inMemory(),
        config,
        makeFedOptions({ dev: false }),
        []
      );
      return result.mappings[0]!;
    }

    it('formats the version with the requested range', async () => {
      expect(await mappingFor({ version: '2.1.0', requiredVersion: { range: '^' } })).toMatchObject(
        {
          requiredVersion: '^2.1.0',
          version: '2.1.0',
        }
      );
    });

    it('drops the prefix for an exact range', async () => {
      expect(
        await mappingFor({ version: '2.1.0', requiredVersion: { range: 'exact' } })
      ).toMatchObject({ requiredVersion: '2.1.0' });
    });

    it("maps 'minor' to ^ and 'patch' to ~", async () => {
      const minor = await mappingFor({ version: '2.1.0', requiredVersion: { range: 'minor' } });
      const patch = await mappingFor({ version: '2.1.0', requiredVersion: { range: 'patch' } });

      expect(minor.requiredVersion).toBe('^2.1.0');
      expect(patch.requiredVersion).toBe('~2.1.0');
    });

    // The one place mappings differ from a shared package, whose baseline is the raw spec.
    it('keeps the ~ default when no range is named', async () => {
      expect(await mappingFor({ version: '2.1.0', requiredVersion: {} })).toMatchObject({
        requiredVersion: '~2.1.0',
      });
    });

    it('lets the version inside requiredVersion drive both fields', async () => {
      expect(
        await mappingFor({ version: '2.1.0', requiredVersion: { version: '3.0.0', range: '^' } })
      ).toMatchObject({ requiredVersion: '^3.0.0', version: '3.0.0' });
    });

    it("falls back to the configured version when the object asks for 'auto'", async () => {
      expect(
        await mappingFor({ version: '2.1.0', requiredVersion: { version: 'auto', range: '^' } })
      ).toMatchObject({ requiredVersion: '^2.1.0', version: '2.1.0' });
    });

    it('keeps a prerelease tag attached', async () => {
      expect(
        await mappingFor({ version: '2.1.0-next.1', requiredVersion: { range: '^' } })
      ).toMatchObject({ requiredVersion: '^2.1.0-next.1' });
    });

    // A prerelease with a dash inside the tag, or build metadata after it, must still reach
    // the formatter -- falling through would turn the ~ default into an exact pin.
    it('keeps the default ~ on an awkward prerelease tag', async () => {
      expect(await mappingFor({ version: '1.0.0-rc-1' })).toMatchObject({
        requiredVersion: '~1.0.0-rc-1',
      });
      expect(await mappingFor({ version: '1.0.0-beta.1+sha' })).toMatchObject({
        requiredVersion: '~1.0.0-beta.1+sha',
      });
    });

    // federation.config.js is plain JS, so null gets past the types.
    it('treats a null requiredVersion as absent', async () => {
      expect(
        await mappingFor({ version: '2.1.0', requiredVersion: null as unknown as undefined })
      ).toMatchObject({ requiredVersion: '~2.1.0', version: '2.1.0' });
    });

    it('ignores an empty version inside the object', async () => {
      expect(
        await mappingFor({ version: '2.1.0', requiredVersion: { version: '', range: '^' } })
      ).toMatchObject({ requiredVersion: '^2.1.0', version: '2.1.0' });
    });

    it('leaves a multi-comparator range alone', async () => {
      expect(
        await mappingFor({ version: '>=1.0.0 <2.0.0', requiredVersion: { range: '^' } })
      ).toMatchObject({ requiredVersion: '>=1.0.0 <2.0.0' });
    });

    // mappingVersion is off in makeConfig, so nothing is detected.
    it('stays empty when no version is known', async () => {
      expect(await mappingFor({ requiredVersion: { range: '^' } })).toMatchObject({
        requiredVersion: '',
        version: '',
      });
    });

    it('still takes a literal string verbatim', async () => {
      expect(
        await mappingFor({ version: '2.1.0', requiredVersion: '>=1.0.0 <3.0.0' })
      ).toMatchObject({ requiredVersion: '>=1.0.0 <3.0.0' });
    });
  });

  // The config table is keyed by the pattern the user wrote, not the resolved import.
  it('matches a resolved mapping import against its wildcard pattern', async () => {
    const config = makeConfig({
      sharedMappings: { '@org/ui/button': './libs/ui/button' },
      sharedMappingsConfig: { '@org/ui/*': { singleton: false, strictVersion: false } },
    });

    const result = await bundleExposedAndMappingsCore(
      inMemory(),
      config,
      makeFedOptions({ dev: false }),
      []
    );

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
        chunks: true,
      });
      const adapter = createFakeBuildAdapter({
        results: () => {
          io.setFile('/ws/dist/Comp.js', entryText);
          io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const a = 1;\n');
          return [{ fileName: '/ws/dist/Comp.js' }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
        },
      });

      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        config,
        makeFedOptions(),
        []
      );

      const [chunk] = chunkFiles(result);
      expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
      expect(chunk).not.toBe('chunk-AAAAAAAA.js');
      expect(io.isFile(`/ws/dist/${chunk}`)).toBe(true);
      expect(io.isFile('/ws/dist/chunk-AAAAAAAA.js')).toBe(false);
      expect(io.readText('/ws/dist/Comp.js')).toContain(
        `@nf-internal/${chunk!.replace(/\.js$/, '')}`
      );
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

    const result = await bundleExposedAndMappingsCore(
      { adapter, io },
      makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } }, chunks: true }),
      makeFedOptions({ dev: true }),
      []
    );

    const [chunk] = chunkFiles(result);
    expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
    expect(result.exposes[0]!.outFileName).toBe('Comp.js');
    expect(io.readText('/ws/dist/Comp.js')).toBe(
      `export * from '@nf-internal/${chunk!.replace(/\.js$/, '')}';\n`
    );
  });

  // A bundler may emit a chunk for a dynamic import although the bundle does not split.
  it('names and prefixes a reported chunk with chunks off', async () => {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({
      results: () => {
        io.setFile('/ws/dist/Comp.js', "export const l = () => import('./576.js');\n");
        io.setFile('/ws/dist/576.js', 'export const a = 1;\n');
        return [{ fileName: '/ws/dist/Comp.js' }, { fileName: '/ws/dist/576.js' }];
      },
    });

    const result = await bundleExposedAndMappingsCore(
      { adapter, io },
      makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } }, chunks: false }),
      makeFedOptions(),
      []
    );

    const [chunk] = chunkFiles(result);
    expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
    expect(io.readText('/ws/dist/Comp.js')).toContain(
      `import('@nf-internal/${chunk!.slice(0, -3)}')`
    );
  });

  // A chunk is a non-entry script the adapter reported: an entry, or a file left in the folder by
  // an earlier build, is no chunk and keeps its relative import.
  it('rewrites only the reported chunks of a bundle', async () => {
    const io = createMemoryIo().setFile('/ws/dist/stale-AAAAAAAA.js', 'export const s = 1;\n');
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' }, './Other': { file: './src/other.ts' } },
      chunks: true,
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
    expect(comp).toMatch(/from '@nf-internal\/chunk-[A-Z2-7]{8}'/);
  });

  // A worker is loaded by URL, not imported: reported as an asset, it is neither renamed nor
  // rewritten, and the entry's reference to it stays as written.
  it('neither renames nor rewrites a script reported as an asset', async () => {
    const io = createMemoryIo();
    const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } }, chunks: true });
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

    const result = await bundleExposedAndMappingsCore(
      { adapter, io },
      config,
      makeFedOptions(),
      []
    );

    expect(result.outputFiles!.map(f => f.fileName)).toContain('chunk-WORKER01.js');
    expect(io.readText('/ws/dist/chunk-WORKER01.js')).toBe(workerText);
    expect(io.readText('/ws/dist/Comp.js')).toContain("new URL('./chunk-WORKER01.js'");
  });

  it('builds a mapping that asked for its own bundle apart from the rest', async () => {
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { '@org/a': './libs/a', '@org/b': './libs/b' },
      sharedMappingsConfig: {
        '@org/a': { singleton: true, strictVersion: false, build: 'separate' },
      },
      chunks: true,
    });
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });

    const result = await bundleExposedAndMappingsCore(
      { adapter, io },
      config,
      makeFedOptions(),
      []
    );

    expect(adapter.calls.build.map(c => c.name)).toEqual([
      'mapping-org_a',
      'mapping-bundle',
      'mapping-or-exposed',
    ]);
    expect(result.mappings.map(m => m.packageName)).toEqual(['@org/a', '@org/b']);
    for (const mapping of result.mappings) expect(mapping).not.toHaveProperty('bundle');
  });

  it('sets up a mapping bundle with its own chunks and the exposed bundle with the global', async () => {
    const config = makeConfig({
      chunks: true,
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { '@org/a': './libs/a', '@org/b': './libs/b' },
      sharedMappingsConfig: {
        '@org/a': { singleton: true, strictVersion: false, build: 'separate', chunks: false },
      },
    });
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });

    await bundleExposedAndMappingsCore({ adapter, io }, config, makeFedOptions(), []);

    expect(adapter.calls.setup.map(c => [c.name, c.options.chunks])).toEqual([
      ['mapping-org_a', false],
      ['mapping-bundle', true],
      ['mapping-or-exposed', true],
    ]);
  });

  // Chunk naming follows each bundle's own chunks, so a mapping that splits while the global
  // setting does not still gets its chunks content-named and imported as `@nf-internal/*`.
  it('names the chunks of a mapping that splits when the global setting does not', async () => {
    const io = createMemoryIo();
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { foo: './libs/foo' },
      sharedMappingsConfig: { foo: { singleton: true, strictVersion: false, chunks: true } },
      chunks: false,
    });
    const adapter = createFakeBuildAdapter({
      results: name => {
        if (name !== 'mapping-bundle') {
          io.setFile('/ws/dist/Comp.js', 'export {};\n');
          return [{ fileName: '/ws/dist/Comp.js' }];
        }
        io.setFile('/ws/dist/foo.js', "export * from './chunk-AAAAAAAA.js';\n");
        io.setFile('/ws/dist/chunk-AAAAAAAA.js', 'export const m = 1;\n');
        return [{ fileName: '/ws/dist/foo.js' }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
      },
    });

    const result = await bundleExposedAndMappingsCore(
      { adapter, io },
      config,
      makeFedOptions(),
      []
    );

    expect(chunkFiles(result)).toEqual([expect.stringMatching(/^chunk-[A-Z2-7]{8}\.js$/)]);
    expect(io.readText('/ws/dist/foo.js')).toMatch(/from '@nf-internal\/chunk-[A-Z2-7]{8}'/);
  });

  it('keeps a mapping chunk and an exposed chunk in separate bundles', async () => {
    const io = createMemoryIo();
    const config = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      sharedMappings: { foo: './libs/foo' },
      chunks: true,
    });
    // Adversarial fixture: a real bundler hashes a chunk's output bytes, so one name means one
    // set of bytes. Here both builds emit a differing chunk under one name, to pin that neither
    // build can reach into the other's output.
    const adapter = createFakeBuildAdapter({
      results: name => {
        const entry = name === 'mapping-bundle' ? '/ws/dist/foo.js' : '/ws/dist/Comp.js';
        const body = name === 'mapping-bundle' ? 'export const m = 1;\n' : 'export const e = 2;\n';
        io.setFile(entry, "export * from './chunk-AAAAAAAA.js';\n");
        io.setFile('/ws/dist/chunk-AAAAAAAA.js', body);
        return [{ fileName: entry }, { fileName: '/ws/dist/chunk-AAAAAAAA.js' }];
      },
    });

    const result = await bundleExposedAndMappingsCore(
      { adapter, io },
      config,
      makeFedOptions(),
      []
    );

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
            name === 'mapping-bundle'
              ? ['foo.js', 'chunk-MAPPING1.js']
              : ['Comp.js', 'chunk-EXPOSED1.js'];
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
        chunks: true,
        features: { ...makeConfig().features, integrityHashes: true },
      });

    const names = (files: { fileName: string }[] = []) => files.map(f => f.fileName).sort();
    const scripts = (files: { fileName: string }[] = []) =>
      names(files).filter(f => f.endsWith('.js'));

    it('reports mapping and exposed chunks among the written files', async () => {
      const io = createMemoryIo();

      const result = await bundleExposedAndMappingsCore(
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
      expect(result.outputFiles!.every(f => f.platform === 'browser')).toBe(true);
    });

    it('hashes chunks into the integrity map', async () => {
      const io = createMemoryIo();

      const result = await bundleExposedAndMappingsCore(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions(),
        []
      );

      expect(Object.keys(result.integrity!)).toEqual(expect.arrayContaining(chunkFiles(result)));
    });

    it('keeps the integrity keys equal to the written scripts', async () => {
      const io = createMemoryIo();

      const result = await bundleExposedAndMappingsCore(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions(),
        []
      );

      expect(Object.keys(result.integrity!).sort()).toEqual(scripts(result.outputFiles));
    });

    it('lists the content-renamed chunks, not the bundler names', async () => {
      const io = createMemoryIo();

      const result = await bundleExposedAndMappingsCore(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions(),
        []
      );

      const published = [
        importedChunk(io, '/ws/dist/foo.js'),
        importedChunk(io, '/ws/dist/Comp.js'),
      ];
      expect(scripts(result.outputFiles)).toEqual(['Comp.js', 'foo.js', ...published].sort());
      expect(names(result.outputFiles)).not.toContain('chunk-MAPPING1.js');
      // The renamed chunk carries its source map along.
      for (const chunk of published) expect(names(result.outputFiles)).toContain(`${chunk}.map`);
      expect(names(result.outputFiles).every(f => io.isFile(`/ws/dist/${f}`))).toBe(true);
    });

    // Records and integrity are built from the final names, after the chunks were renamed.
    it('names production entries <stem>.<hash>.js and publishes and hashes those names', async () => {
      const io = createMemoryIo();

      const result = await bundleExposedAndMappingsCore(
        { adapter: chunkedFixture(io), io },
        chunkedConfig(),
        makeFedOptions({ dev: false }),
        []
      );

      const [comp] = result.exposes.map(e => e.outFileName);
      const [foo] = result.mappings.map(m => m.outFileName);
      expect([comp, foo]).toEqual([hashed('Comp'), hashed('foo')]);
      expect(io.exists('/ws/dist/Comp.js')).toBe(false);
      expect(io.readText(`/ws/dist/${comp}`)).toMatch(/@nf-internal\/chunk-[A-Z2-7]{8}/);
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

      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        makeConfig({
          exposes: { './Comp': { file: './src/comp.ts' } },
          chunks: true,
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
          chunks: true,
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
        chunks: true,
      });
      await bundleExposedAndMappingsCore({ adapter, io }, config, makeFedOptions(), []);
      const chunk = importedChunk(io, '/ws/dist/Comp.js');
      io.setFile(`/ws/dist/${chunk}.map`, '{}');

      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        config,
        makeFedOptions(),
        []
      );

      expect(names(result.outputFiles)).toEqual(['Comp.js', chunk].sort());
    });

    it('reports file names inside an absolute output path', async () => {
      const io = createMemoryIo();
      const adapter = createFakeBuildAdapter({
        io,
        results: [{ fileName: '/out/dist/Comp.js' }, { fileName: '/out/dist/chunk-AAAAAAAA.js' }],
      });

      const result = await bundleExposedAndMappingsCore(
        { adapter, io },
        makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } }, chunks: true }),
        makeFedOptions({ outputPath: '/out/dist' }),
        []
      );

      expect(names(result.outputFiles)).toEqual([
        'Comp.js',
        expect.stringMatching(/^chunk-[A-Z2-7]{8}\.js$/),
      ]);
    });

    // A name relative to outdir used to fail with a bare ENOENT in the chunk rewrite.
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
            chunks: true,
            features: { ...makeConfig().features, integrityHashes: true },
          }),
          makeFedOptions(),
          []
        )
      ).rejects.toThrow("NFBuildAdapter.build returned a relative fileName 'Comp.js'");
    });

    const chunkedComp = makeConfig({
      exposes: { './Comp': { file: './src/comp.ts' } },
      chunks: true,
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
    // it by content, so the rewrite used to fail with a bare ENOENT.
    it('rejects a rebuild that reports a chunk it did not write', async () => {
      const io = createMemoryIo();
      let builds = 0;
      const adapter = createFakeBuildAdapter({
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
    const adapter = createFakeBuildAdapter({ results: [{ fileName: '/ws/dist/Comp.js' }] });
    const config = makeConfig({ exposes: { './Comp': { file: './src/comp.ts' } } });
    const fedOptions = makeFedOptions();

    // The full build sets the context up; the fake, like a real adapter, rejects a build without one.
    await bundleExposedAndMappingsCore(onDisk(adapter), config, fedOptions, []);
    await bundleExposedAndMappingsCore(onDisk(adapter), config, fedOptions, [], ['/ws/src/x.ts']);

    expect(adapter.calls.setup).toHaveLength(1);
    expect(adapter.calls.build.at(-1)!.modifiedFiles).toEqual(['/ws/src/x.ts']);
  });

  // One resolver per cache, which normalize creates on every init, and one session per run.
  describe('the mapping resolver', () => {
    const mapped = () =>
      makeConfig({
        exposes: { './Comp': { file: './src/comp.ts' } },
        sharedMappings: { '@org/a': '/ws/libs/a/index.ts', '@org/b': '/ws/libs/b/index.ts' },
        sharedMappingsConfig: {
          '@org/b': { singleton: true, strictVersion: false, build: 'separate' },
        },
      });

    it('hands every mapping and exposed bundle the one resolver core holds', async () => {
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
      expect(new Set(resolvers)).toEqual(new Set([fedOptions.federationCache.mappingResolver]));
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

    // A full build sets every context up again with the same function; its session still starts
    // anew. The cache, and with it the resolver, is new on every init.
    it('hands a later full build the same resolver, reset', async () => {
      const adapter = createFakeBuildAdapter();
      const fedOptions = makeFedOptions();

      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, []);
      const resolver = fedOptions.federationCache.mappingResolver!;
      const reset = vi.spyOn(resolver, 'reset');
      await bundleExposedAndMappingsCore(onDisk(adapter), mapped(), fedOptions, []);

      expect(adapter.calls.setup.at(-1)!.options.resolveMappingImport).toBe(resolver);
      expect(reset).toHaveBeenCalledOnce();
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

// Pins the mapping output of every build mode without declared packages (core#198): such a config
// must keep these bundles, `bundle` fields and published records.
describe('mapping output without declared packages', () => {
  const cfg = { singleton: true, strictVersion: false };
  // Shaped like discussion #176: domain-named libraries, a library next to its own secondary, one
  // mapping in each other build mode, and a library whose entries land in two bundles (`@org/b` on
  // its own, `@org/b/extra` in the default).
  const config = () =>
    makeConfig({
      chunks: true,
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
      sharedMappingsConfig: {
        '@org/b': { ...cfg, build: 'separate' },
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
    const info = assembleFederationInfo(config(), fedOptions, artifactInfo);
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
      [
        'mapping-bundle',
        true,
        [
          '_org_b_extra.js',
          '_org_lib.js',
          '_org_lib_testing.js',
          '_shared_components_collapse.js',
          '_shared_components_table.js',
        ],
      ],
      ['mapping-org_b', true, ['_org_b.js']],
      ['mapping-org_c', true, ['_org_c_x.js', '_org_c_y.js']],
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
      ['@org/b/extra', ['@org/b/extra']],
      ['@org/b', ['@org/b']],
      ['@org/c/x', ['@org/c/x']],
      ['@org/c/y', ['@org/c/y']],
    ]);
    for (const record of info.shared) expect(record).not.toHaveProperty('bundle');
  });
});

// sharing/06: without a .package() declaration every mapping is a package of its own, so mappings
// that share an npm-style name never take each other's config or version.
describe('mapping output for undeclared mappings that differ', () => {
  afterEach(() => vi.restoreAllMocks());

  async function build(cfg: NormalizedFederationConfig, io = createMemoryIo()) {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const adapter = createFakeBuildAdapter({ io });
    const fedOptions = makeFedOptions({ dev: false, workspaceRoot: '/ws' });
    const artifactInfo = await bundleExposedAndMappingsCore({ adapter, io }, cfg, fedOptions, []);
    const info = assembleFederationInfo(cfg, fedOptions, artifactInfo);
    return { info, warn };
  }

  it('publishes each with its own config, without a warning', async () => {
    const { info, warn } = await build(
      makeConfig({
        sharedMappings: {
          '@org/ui/table': './libs/ui/table',
          '@org/ui/button': './libs/ui/button',
        },
        sharedMappingsConfig: {
          '@org/ui/button': { singleton: false, strictVersion: false, pool: 'b' },
          '*': { singleton: true, strictVersion: false, pool: 'a' },
        },
      })
    );

    expect(
      info.shared.map(s => [s.packageName, s.singleton, s.pool, Object.keys(s.entries)])
    ).toEqual([
      ['@org/ui/table', true, 'a', ['@org/ui/table']],
      ['@org/ui/button', false, 'b', ['@org/ui/button']],
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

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
        features: { ...makeConfig().features, mappingVersion: true },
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
  const pkg: NormalizedMappingConfig = { singleton: true, strictVersion: false };
  const config = () =>
    makeConfig({
      chunks: true,
      sharedMappings: {
        '@shared/components/table': './libs/components/table',
        '@shared/components/collapse': './libs/components/collapse',
        '@org/lib': './libs/lib',
        '@org/lib/testing': './libs/lib/testing',
        '@org/library': './libs/library',
      },
      sharedMappingsConfig: { '*': pkg },
      sharedMappingPackages: {
        '@shared/components/table': pkg,
        '@shared/components/collapse': pkg,
        '@org/lib': pkg,
      },
    });

  async function build() {
    const io = createMemoryIo();
    const adapter = createFakeBuildAdapter({ io });
    const fedOptions = makeFedOptions({ dev: false });
    const cfg = config();
    const artifactInfo = await bundleExposedAndMappingsCore({ adapter, io }, cfg, fedOptions, []);
    return { adapter, info: assembleFederationInfo(cfg, fedOptions, artifactInfo) };
  }

  it('bundles declared packages with the other mappings', async () => {
    const { adapter } = await build();

    expect(
      adapter.calls.setup.map(c => [
        c.name,
        c.options.chunks,
        c.options.entryPoints.map(ep => ep.outName),
      ])
    ).toEqual([
      [
        'mapping-bundle',
        true,
        [
          '_org_lib.js',
          '_org_lib_testing.js',
          '_org_library.js',
          '_shared_components_collapse.js',
          '_shared_components_table.js',
        ],
      ],
    ]);
  });

  it('publishes one dense record per declared package', async () => {
    const { info } = await build();

    expect(info.shared.map(s => ('entries' in s ? [s.packageName, s.entries] : s))).toEqual([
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

  // The config is one per package by construction, but each entry point reads its version from its
  // own package.json. The user clustered them into one package, so it publishes one version (W15).
  describe('versions', () => {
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
        sharedMappingPackages: { '@org/lib': pkg },
        features: { ...makeConfig().features, mappingVersion: true },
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

      const info = assembleFederationInfo(cfg, fedOptions, await run);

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

    // The check and the published record share one read of each package.json.
    it('warns once about a malformed package.json', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const { run } = await buildVersions('{ not json');
      await run.catch(() => undefined);

      expect(warn.mock.calls.filter(([m]) => String(m).includes('Failed to parse'))).toHaveLength(
        1
      );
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

  // A type change only: a plain-JS adapter without one still builds, keyed by core alone.
  // externalsCacheKey stays as a deprecated alternative until contract/05.
  it('require the adapter to declare its shared cache key under either name', () => {
    type Members = Omit<NFBuildAdapter, 'sharedCacheKey' | 'externalsCacheKey'>;
    expectTypeOf<Members>().not.toExtend<NFBuildAdapter>();
    expectTypeOf<Members & { sharedCacheKey: SharedCacheKey }>().toExtend<NFBuildAdapter>();
    expectTypeOf<Members & { externalsCacheKey: SharedCacheKey }>().toExtend<NFBuildAdapter>();
    expectTypeOf<ExternalsCacheKey>().toEqualTypeOf<SharedCacheKey>();
  });

  it('keep NFBuildAdapterOptions as an alias', () => {
    expectTypeOf<NFBuildAdapterOptions>().toEqualTypeOf<NFBundleOptions>();
    const options: NFBundleOptions = {
      kind: 'shared',
      entryPoints: [],
      bareImports: [],
      outdir: '/out',
      // @ts-expect-error The mapping resolver replaces the mapped paths.
      mappedPaths: {},
    };
    void options;
  });
});
