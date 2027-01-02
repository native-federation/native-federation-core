import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { bundleSharedCore as bundleCore, type SharedBundleResult } from './bundle-shared.js';
import type { SharedBundlePlan } from './shared-bundle-plan.js';
import { DEFAULT_CHUNK_FILES, type ChunkFilesConfig } from '../../domain/core/chunk.js';
import {
  getChecksumCore,
  parseBuilderVersion,
  readBuilderPackageJson,
} from '../cache/cache-persistence.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import {
  createFakeBuildAdapter,
  type FakeBuildAdapter,
} from './__test-helpers__/fake-build-adapter.js';
import { logger } from '../../utils/logger.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { createPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import type { IoPort } from '../../domain/utils/io-port.contract.js';
import type { SharedCacheKey, NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import { clustered, type FlatEntry } from '../../config/__test-helpers__/shared-packages.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

describe('readBuilderPackageJson', () => {
  it('walks up to the nearest package.json regardless of file depth', () => {
    const mem = createMemoryIo().setFile('/pkg/package.json', '{"version":"9.9.9"}');
    expect(readBuilderPackageJson(mem, '/pkg/dist/lib/core/build/bundle-shared.js')).toBe(
      '{"version":"9.9.9"}'
    );
  });

  it('returns the closest package.json when several exist on the path', () => {
    const mem = createMemoryIo()
      .setFile('/pkg/package.json', '{"version":"1.0.0"}')
      .setFile('/pkg/dist/package.json', '{"version":"2.0.0"}');
    expect(readBuilderPackageJson(mem, '/pkg/dist/lib/x.js')).toBe('{"version":"2.0.0"}');
  });

  it('falls back to "{}" when no package.json is found', () => {
    const mem = createMemoryIo();
    expect(readBuilderPackageJson(mem, '/nowhere/lib/x.js')).toBe('{}');
  });

  it('finds the builder package.json when installed under node_modules', () => {
    const mem = createMemoryIo().setFile(
      '/app/node_modules/@softarc/native-federation/package.json',
      '{"version":"4.1.3"}'
    );
    expect(
      readBuilderPackageJson(
        mem,
        '/app/node_modules/@softarc/native-federation/dist/lib/core/build/bundle-shared.js'
      )
    ).toBe('{"version":"4.1.3"}');
  });

  it('does not ascend past node_modules into an unrelated package.json', () => {
    const mem = createMemoryIo().setFile('/app/package.json', '{"version":"7.7.7"}');
    expect(
      readBuilderPackageJson(mem, '/app/node_modules/@softarc/native-federation/dist/lib/x.js')
    ).toBe('{}');
  });
});

describe('parseBuilderVersion', () => {
  it('extracts the version field', () => {
    expect(parseBuilderVersion('{"version":"4.1.3"}')).toBe('4.1.3');
  });

  it('returns "" when version is absent', () => {
    expect(parseBuilderVersion('{}')).toBe('');
  });

  it('returns "" on invalid JSON instead of throwing', () => {
    expect(parseBuilderVersion('')).toBe('');
    expect(parseBuilderVersion('not json')).toBe('');
  });
});

// bundleSharedCore walks up to the nearest package.json; this spec shares its folder, so the
// walk-up resolves the ROOT_PKG seeded below.
const ROOT_PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../package.json');

const BUILD_OPTIONS = { platform: 'browser' as const, bundleName: 'shared', chunks: false };

// The plan of one bundle; keys are specifiers, grouped into packages by `clustered`.
const planOf = (
  flat: Readonly<Record<string, Partial<FlatEntry>>>,
  bareImports: string[] = [],
  options: { platform: 'browser' | 'node'; bundleName: string; chunks: boolean } = BUILD_OPTIONS
): SharedBundlePlan => ({ ...options, packages: clustered(flat), bareImports });

// Every entry file a bundle returned, in package and entry order.
const files = (result: SharedBundleResult) =>
  Object.values(result.entries).flatMap(entries => Object.values(entries));

const emptyRepo: PackageJsonRepository = {
  findDepPackageJson: () => null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readJson: () => ({}) as any,
  exists: () => false,
};

function makeConfig(): NormalizedFederationConfig {
  return {
    name: 'app',
    exposes: {},
    shared: {},
    sharedMappings: {},
    externals: [],
    platform: 'browser',
    chunkFiles: { prefix: 'chunk-', relative: true },
    features: {
      integrityHashes: false,
      strictImports: false,
    },
  };
}

type AdapterlessContext = Omit<BuildContext, 'adapter'>;

// Every row names its adapter next to its io; the build reads it from the context.
const bundleSharedCore = (
  { adapter, ...deps }: Parameters<typeof bundleCore>[0] & { adapter: NFBuildAdapter },
  plan: SharedBundlePlan,
  config: NormalizedFederationConfig,
  fedOptions: AdapterlessContext
) => bundleCore(deps, plan, config, { ...fedOptions, adapter });

function makeFedOptions(overrides: Partial<AdapterlessContext> = {}): AdapterlessContext {
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    federationConfig: 'federation.config.js',
    dev: false,
    federationCache: { cachePath: '/cache' },
    entryPoints: [],
    ...overrides,
  };
}

describe('bundleSharedCore (via injected io, repo and build adapter)', () => {
  // `exclude` may empty a package, and an entry point that does not resolve drops out.
  it('a package with no entry point builds nothing', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      planOf({}),
      makeConfig(),
      makeFedOptions()
    );

    expect(result).toEqual({ entries: {}, outputFiles: [] });
    expect(adapter.calls.setup).toHaveLength(0);
  });

  it('bundles a custom entry from its configured file', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, FlatEntry> = {
      foo: {
        packageName: 'foo',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        build: 'package',
        custom: { file: 'foo/index.js', esm: true },
      },
    };

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      planOf(sharedBundles, ['rxjs']),
      makeConfig(),
      makeFedOptions()
    );

    expect(result.entries).toEqual({ foo: { foo: expect.stringMatching(/^foo\..{10}\.js$/) } });
    expect(adapter.calls.setup).toHaveLength(1);
    expect(adapter.calls.setup[0]!.options.kind).toBe('shared');
    expect(adapter.calls.dispose).toHaveLength(1);
    // metadata persisted through the injected io
    expect(mem.exists(path.join('/cache', 'shared.meta.json'))).toBe(true);
  });

  // Core renames its own entries' outName after the build; the copies setup
  // received keep what the adapter was asked to write, sorted by outName whatever the config's
  // key order.
  it('hands setup copies holding only fileName and outName, sorted by outName', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const pkg = (entryPoint: string): FlatEntry => ({
      packageName: entryPoint.split('/')[0]!,
      singleton: true,
      strictVersion: false,
      requiredVersion: '^1.0.0',
      version: '1.0.0',
      chunks: false,
      build: 'package',
      custom: { file: entryPoint, esm: true },
    });

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      planOf({ zeta: pkg('zeta/index.js'), alpha: pkg('alpha/index.js') }),
      makeConfig(),
      makeFedOptions()
    );

    const entryPoints = adapter.calls.setup[0]!.options.entryPoints;
    expect(entryPoints.map(ep => ep.fileName)).toEqual(['alpha/index.js', 'zeta/index.js']);
    for (const ep of entryPoints) expect(Object.keys(ep)).toEqual(['fileName', 'outName']);
    expect(entryPoints.map(ep => ep.outName)).not.toContain(files(result)[0]!);
  });

  // `main` often lacks its extension or names a folder; a custom entry may too.
  it('hands setup the files on disk of a package and of a custom entry', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/ws/node_modules/bar/package.json', '{"version":"1.0.0","main":"lib"}')
      .setFile('/ws/node_modules/bar/lib/index.js', '')
      .setFile('/ws/vendor/foo.js', '');
    const adapter = createFakeBuildAdapter({ io: mem });
    const pkg = (name: string, source: Partial<FlatEntry>) => ({
      packageName: name,
      singleton: true,
      strictVersion: false,
      requiredVersion: '^1.0.0',
      version: '1.0.0',
      chunks: false,
      build: 'package' as const,
      ...source,
    });

    await bundleSharedCore(
      { io: mem, repo: createPackageJsonRepository(mem), adapter },
      planOf({
        bar: pkg('bar', { packageJson: '/ws/node_modules/bar/package.json' }),
        foo: pkg('foo', { custom: { file: '/ws/vendor/foo', esm: true } }),
      }),
      makeConfig(),
      makeFedOptions()
    );

    expect(adapter.calls.setup[0]!.options.entryPoints.map(ep => ep.fileName)).toEqual([
      path.resolve('/ws/node_modules/bar/lib/index.js'),
      path.resolve('/ws/vendor/foo.js'),
    ]);
  });

  // A shared package never imports into a workspace lib, so it gets no mapping resolver.
  it('passes no mapping resolver, even when the config maps something', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const config = {
      ...makeConfig(),
      sharedMappings: mappingPackages({ '@org/a': '/ws/libs/a/index.ts' }),
    };

    await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      planOf({
        foo: {
          packageName: 'foo',
          singleton: true,
          strictVersion: false,
          requiredVersion: '^1.0.0',
          version: '1.0.0',
          chunks: false,
          build: 'package',
          custom: { file: 'foo/index.js', esm: true },
        },
      }),
      config,
      makeFedOptions()
    );

    expect(adapter.calls.setup[0]!.options).not.toHaveProperty('resolveMappingImport');
  });

  // core#156: path.join would nest an absolute outputPath under workspaceRoot (/ws/out/dist).
  it('copies to an absolute outputPath on both the fresh and the cached path', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const sharedBundles: Record<string, FlatEntry> = {
      foo: {
        packageName: 'foo',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        build: 'package',
        custom: { file: 'foo/index.js', esm: true },
      },
    };
    const fedOptions = makeFedOptions({ outputPath: '/out/dist' });
    const run = (adapter: FakeBuildAdapter) =>
      bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter },
        planOf(sharedBundles),
        makeConfig(),
        fedOptions
      );

    const fresh = await run(createFakeBuildAdapter({ io: mem }));
    const outFile = path.join('/out/dist', files(fresh)[0]!);
    expect(mem.isFile(outFile)).toBe(true);

    mem.remove(outFile);
    const cachedAdapter = createFakeBuildAdapter({ io: mem });
    await run(cachedAdapter);
    expect(cachedAdapter.calls.setup).toHaveLength(0);
    expect(mem.isFile(outFile)).toBe(true);
    expect(mem.exists('/ws/out')).toBe(false);
  });

  // The Angular adapter needs the packages a shared bundle inlined for 3rdpartylicenses.txt; a hit
  // runs no build, so that data has to come back from the cache entry.
  describe('adapter cacheData', () => {
    const fooBundle: Record<string, FlatEntry> = {
      foo: {
        packageName: 'foo',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        build: 'package',
        custom: { file: 'foo/index.js', esm: true },
      },
    };
    const run = (mem: ReturnType<typeof createMemoryIo>, adapter: NFBuildAdapter) =>
      bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter },
        planOf(fooBundle),
        makeConfig(),
        makeFedOptions()
      );
    const metadataFile = (mem: ReturnType<typeof createMemoryIo>) =>
      mem.files().find(f => f.endsWith('.meta.json'))!;

    afterEach(() => vi.restoreAllMocks());

    it('returns what the adapter read before dispose, and the same data on a hit', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const fresh = createFakeBuildAdapter({ io: mem });
      // Read before dispose: an adapter may drop its per-bundle state there.
      fresh.cacheData = async name =>
        fresh.calls.dispose.length === 0 ? { name, packages: ['foo'] } : null;

      const built = await run(mem, fresh);

      const cached = createFakeBuildAdapter({ io: mem });
      cached.cacheData = () => {
        throw new Error('a hit runs no build');
      };
      const hit = await run(mem, cached);

      expect(cached.calls.setup).toHaveLength(0);
      expect(built.adapterData).toEqual({ name: 'shared', packages: ['foo'] });
      expect(hit.adapterData).toEqual(built.adapterData);
    });

    // Otherwise a fresh build hands back a Set and the next hit an empty object.
    it('hands back the JSON shape on a fresh build too', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ io: mem });
      adapter.cacheData = () => ({ packages: new Set(['foo']), path: undefined });

      expect((await run(mem, adapter)).adapterData).toEqual({ packages: {} });
    });

    it('names the bundle when the data is not JSON-serializable', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ io: mem });
      adapter.cacheData = () => ({ size: 1n });

      await expect(run(mem, adapter)).rejects.toThrow(
        "The build adapter's cacheData for 'shared' is not JSON-serializable"
      );
      expect(adapter.calls.dispose).toHaveLength(1);
    });

    // JSON.stringify returns undefined for a function rather than throwing, and JSON.parse(undefined)
    // would surface as '"undefined" is not valid JSON'.
    it('says what was returned when the data stringifies to nothing', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ io: mem });
      adapter.cacheData = () => () => ['foo'];

      await expect(run(mem, adapter)).rejects.toThrow(
        "cacheData for 'shared' is not JSON-serializable: it returned a function"
      );
    });

    // The cache hands the same object to every rebuild that skips the shared bundles, so an edit in
    // place would be read back on the next one.
    it('freezes the data on a fresh build and on a hit', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ io: mem });
      adapter.cacheData = () => ({ packages: ['foo'] });

      const built = (await run(mem, adapter)).adapterData as { packages: string[] };
      const hit = (await run(mem, adapter)).adapterData as { packages: string[] };

      expect(adapter.calls.setup).toHaveLength(1);
      for (const data of [built, hit]) {
        expect(Object.isFrozen(data)).toBe(true);
        expect(() => data.packages.push('bar')).toThrow(TypeError);
      }
    });

    // An entry from before the adapter provided the data would otherwise serve none, silently.
    it('misses an entry written without the data once the adapter provides it', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      await run(mem, createFakeBuildAdapter({ io: mem }));
      expect(JSON.parse(mem.readText(metadataFile(mem)))).not.toHaveProperty('adapterData');

      const adapter = createFakeBuildAdapter({ io: mem });
      adapter.cacheData = () => ['foo'];
      const result = await run(mem, adapter);

      expect(adapter.calls.setup).toHaveLength(1);
      expect(result.adapterData).toEqual(['foo']);
    });

    // null, not undefined, so the entry keeps the key and is not missed on every build.
    it('stores data that is absent as null and hits on it', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const fresh = createFakeBuildAdapter({ io: mem });
      fresh.cacheData = () => undefined;
      await run(mem, fresh);

      const cached = createFakeBuildAdapter({ io: mem });
      cached.cacheData = () => undefined;
      const hit = await run(mem, cached);

      expect(cached.calls.setup).toHaveLength(0);
      expect(hit.adapterData).toBeNull();
    });

    // The package bundled fine, so the '.skip()' hint would send the user the wrong way.
    it('does not blame the package when cacheData fails', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ io: mem });
      adapter.cacheData = async () => {
        throw new Error('cacheData failed');
      };
      const notice = vi.spyOn(logger, 'notice').mockImplementation(() => {});
      const error = vi.spyOn(logger, 'error').mockImplementation(() => {});

      await expect(run(mem, adapter)).rejects.toThrow('cacheData failed');

      expect(adapter.calls.dispose).toHaveLength(1);
      expect(notice).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });
  });

  // A cached bundle is built against one bare import list; serving it against another either leaves a
  // bare import nothing resolves or keeps a private copy of what is now shared.
  describe('cache entries built against other bare imports', () => {
    const SEPARATE = { ...BUILD_OPTIONS, bundleName: 'foo-bundle' };
    const sharedBundles: Record<string, FlatEntry> = {
      foo: {
        packageName: 'foo',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        build: 'package',
        custom: { file: 'foo/index.js', esm: true },
        packageJson: '/ws/node_modules/foo/package.json',
      },
    };

    // foo depends on bar; baz is installed but unrelated.
    const setup = () => {
      const mem = createMemoryIo()
        .setFile(ROOT_PKG, '{}')
        .setFile('/ws/node_modules/foo/package.json', '{"dependencies":{"bar":"^1.0.0"}}')
        .setFile('/ws/node_modules/bar/package.json', '{"version":"1.0.0"}')
        .setFile('/ws/node_modules/baz/package.json', '{"version":"1.0.0"}');
      const repo = createPackageJsonRepository(mem);
      const fedOptions = makeFedOptions();
      const run = (
        planBareImports: string[],
        userExternals: string[] = [],
        body = 'export {};'
      ) => {
        const adapter = createFakeBuildAdapter({ io: mem, contents: () => body });
        return bundleSharedCore(
          { io: mem, repo, adapter },
          planOf(sharedBundles, planBareImports, SEPARATE),
          { ...makeConfig(), externals: userExternals },
          fedOptions
        ).then(() => adapter.calls.setup.length);
      };
      return { mem, run };
    };

    it('misses once a specifier the bundle imports is no longer kept bare (pruned)', async () => {
      const { run } = setup();
      const importsBar = "import 'bar';\nexport {};";
      expect(await run(['bar'], [], importsBar)).toBe(1);
      expect(await run(['bar'], [], importsBar)).toBe(0);
      expect(await run([], [], importsBar)).toBe(1);
    });

    it('keeps the entry when a removed bare import was never imported', async () => {
      const { run } = setup();
      expect(await run(['bar'])).toBe(1);
      expect(await run([])).toBe(0);
    });

    it('misses once a package the entries depend on becomes a bare import', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run(['bar/testing'])).toBe(1);
    });

    it('keeps the entry when an unrelated package becomes a bare import', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run(['baz'])).toBe(0);
    });

    it('misses once config.externals gains an entry the adapter receives', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run(['host-sdk'], ['host-sdk'])).toBe(1);
    });

    // The key hashes the bare imports planSharedBundles passes, not config.externals itself.
    it('keeps the entry when config.externals gains an entry this plan does not pass', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run([], ['foo/internal'])).toBe(0);
    });
  });

  // The bundle inlines what is not shared, so a cached one holds the dependency versions it was
  // built from, whatever its own packages' versions say.
  describe('cache entries built from other installed dependencies', () => {
    const LIB: Partial<FlatEntry> = {
      packageName: 'lib',
      singleton: true,
      strictVersion: false,
      requiredVersion: '^1.0.0',
      version: '1.0.0',
      chunks: false,
      build: 'package',
      packageJson: '/ws/node_modules/lib/package.json',
    };

    const setup = (lib = LIB, evaluateModule?: () => unknown) => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const install = (dir: string, version: string, fields: object = {}) => {
        const name = dir.slice(dir.lastIndexOf('node_modules/') + 'node_modules/'.length);
        mem.setFile(
          `/ws/${dir}/package.json`,
          JSON.stringify({ name, version, module: 'index.js', ...fields })
        );
        mem.setFile(`/ws/${dir}/index.js`, 'export {};');
      };
      const repo = createPackageJsonRepository(mem);
      const run = async (bareImports: string[] = []) => {
        const adapter = createFakeBuildAdapter({ io: mem });
        await bundleSharedCore(
          { io: mem, repo, adapter, evaluateModule },
          planOf({ lib }, bareImports, { ...BUILD_OPTIONS, bundleName: 'browser-lib' }),
          makeConfig(),
          makeFedOptions()
        );
        return adapter.calls.build.length === 1 ? 'built' : 'hit';
      };
      return { mem, install, run };
    };

    beforeEach(() => vi.spyOn(logger, 'info').mockImplementation(() => undefined));
    afterEach(() => vi.restoreAllMocks());

    it('misses once an inlined dependency is upgraded, and hits again after', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { tiny: '^1.0.0' } });
      install('node_modules/tiny', '1.0.0');
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      install('node_modules/tiny', '1.0.1');
      expect([await run(), await run()]).toEqual(['built', 'hit']);
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('lib > tiny@1.0.1'));
    });

    it('misses once a dependency of a dependency is upgraded', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { mid: '1' } });
      install('node_modules/mid', '1.0.0', { dependencies: { deep: '1' } });
      install('node_modules/deep', '1.0.0');
      expect(await run()).toBe('built');

      install('node_modules/deep', '1.0.1');
      expect(await run()).toBe('built');
    });

    // After an upgrade pnpm points the link at the new version and leaves the old folder behind.
    it('misses once a pnpm link moves, though the old version is still on disk', async () => {
      const { mem, install, run } = setup();
      const store = 'node_modules/.pnpm';
      const link = `/ws/${store}/lib@1.0.0/node_modules/tiny`;
      install(`${store}/lib@1.0.0/node_modules/lib`, '1.0.0', { dependencies: { tiny: '^1.0.0' } });
      install(`${store}/tiny@1.0.0/node_modules/tiny`, '1.0.0');
      install(`${store}/tiny@1.0.1/node_modules/tiny`, '1.0.1');
      mem.setSymlink('/ws/node_modules/lib', `/ws/${store}/lib@1.0.0/node_modules/lib`);
      mem.setSymlink(link, `/ws/${store}/tiny@1.0.0/node_modules/tiny`);
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      mem.setSymlink(link, `/ws/${store}/tiny@1.0.1/node_modules/tiny`);
      expect([await run(), await run()]).toEqual(['built', 'hit']);
    });

    it('hits when only a dependency kept bare, or one of its own, is upgraded', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { rxjs: '7' } });
      install('node_modules/rxjs', '7.0.0', { dependencies: { tslib: '2' } });
      install('node_modules/tslib', '2.0.0');
      expect(await run(['rxjs'])).toBe('built');

      install('node_modules/rxjs', '7.0.1', { dependencies: { tslib: '2' } });
      install('node_modules/tslib', '2.0.1');
      expect(await run(['rxjs'])).toBe('hit');
    });

    // Core loads a CommonJS package for its export names, and what it re-exports with it.
    describe('a CommonJS package that re-exports one kept bare', () => {
      const setupCjs = (names: () => Record<string, unknown>) => {
        const lib = setup(LIB, names);
        const upgradeRxjs = (version: string) => lib.install('node_modules/rxjs', version);
        lib.install('node_modules/lib', '1.0.0', {
          module: undefined,
          main: 'index.js',
          dependencies: { rxjs: '7' },
        });
        lib.mem.setFile('/ws/node_modules/lib/index.js', "module.exports = require('rxjs');");
        upgradeRxjs('7.0.0');
        return { ...lib, upgradeRxjs };
      };

      it('misses once that one is upgraded, and hits again after', async () => {
        let names: Record<string, unknown> = { of: 1 };
        const { run, upgradeRxjs } = setupCjs(() => names);
        expect([await run(['rxjs']), await run(['rxjs'])]).toEqual(['built', 'hit']);

        names = { of: 1, added: 1 };
        upgradeRxjs('7.0.1');
        expect([await run(['rxjs']), await run(['rxjs'])]).toEqual(['built', 'hit']);
      });

      // Default-only so far, so there is no synthesized entry to tell it by.
      it.each([
        { title: 'had no names', before: () => ({}) },
        {
          title: 'did not load',
          before: () => {
            throw new Error('boom');
          },
        },
      ])('misses too when it $title before', async ({ before }) => {
        vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const { run, upgradeRxjs } = setupCjs(before);
        expect(await run(['rxjs'])).toBe('built');

        upgradeRxjs('7.0.1');
        expect(await run(['rxjs'])).toBe('built');
      });
    });

    // Both versions stay installed, so the set of installed packages alone does not change.
    it('misses once a dependency moves to another version that was installed already', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { a: '1', b: '1', c: '1' } });
      for (const name of ['a', 'b', 'c']) {
        install(`node_modules/${name}`, '1.0.0', { dependencies: { tiny: '*' } });
      }
      install('node_modules/tiny', '1.0.0');
      install('node_modules/b/node_modules/tiny', '2.0.0');
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      install('node_modules/a/node_modules/tiny', '2.0.0');
      expect([await run(), await run()]).toEqual(['built', 'hit']);
    });

    it('misses once one of several copies of a version gets another dependency', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { a: '1', b: '1', c: '1' } });
      const tinyOf = (name: string, version: string) =>
        install(`node_modules/${name}/node_modules/mid/node_modules/tiny`, version);
      for (const name of ['a', 'b', 'c']) {
        install(`node_modules/${name}`, '1.0.0', { dependencies: { mid: '1' } });
        install(`node_modules/${name}/node_modules/mid`, '1.0.0', { dependencies: { tiny: '1' } });
        tinyOf(name, name === 'c' ? '1.0.1' : '1.0.0');
      }
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      tinyOf('b', '1.0.1');
      expect([await run(), await run()]).toEqual(['built', 'hit']);
    });

    it('terminates on a dependency cycle and sees a change behind it', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { a: '1' } });
      install('node_modules/a', '1.0.0', { dependencies: { b: '1' } });
      install('node_modules/b', '1.0.0', { dependencies: { a: '1', lib: '1' } });
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      install('node_modules/b', '1.0.1', { dependencies: { a: '1', lib: '1' } });
      expect(await run()).toBe('built');
    });

    it('hits with an optional peer that is not installed, and misses once it is', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', {
        peerDependencies: { opt: '1' },
        peerDependenciesMeta: { opt: { optional: true } },
      });
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      install('node_modules/opt', '1.0.0');
      expect([await run(), await run()]).toEqual(['built', 'hit']);
    });

    it.each(['{ truncated', '', 'null'])(
      'hits with a package.json that holds %j, until it or another dependency changes',
      async text => {
        const { mem, install, run } = setup();
        install('node_modules/lib', '1.0.0', { dependencies: { bad: '1', tiny: '1' } });
        install('node_modules/tiny', '1.0.0');
        mem.setFile('/ws/node_modules/bad/package.json', text);
        expect([await run(), await run()]).toEqual(['built', 'hit']);

        install('node_modules/tiny', '1.0.1');
        expect([await run(), await run()]).toEqual(['built', 'hit']);
        install('node_modules/bad', '1.0.0');
        expect([await run(), await run()]).toEqual(['built', 'hit']);
      }
    );

    it('builds and hits with a dependency that has no name', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { '': '1' } });
      expect([await run(), await run()]).toEqual(['built', 'hit']);
    });

    it('reads a package.json that starts with a byte order mark', async () => {
      const { mem, install, run } = setup();
      const bom = '\uFEFF{"name":"tiny","version":"1.0.0","dependencies":{"deep":"1"}}';
      install('node_modules/lib', '1.0.0', { dependencies: { tiny: '1' } });
      install('node_modules/deep', '1.0.0');
      mem.setFile('/ws/node_modules/tiny/package.json', bom);
      expect(mem.readText('/ws/node_modules/tiny/package.json')).toBe(bom);
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      install('node_modules/deep', '1.0.1');
      expect(await run()).toBe('built');
    });

    // lib imports zed without declaring it, so it may hold a copy though only mid, kept bare,
    // declares it.
    it('misses once a package only a bare dependency declares is kept bare too', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { mid: '1' } });
      install('node_modules/mid', '1.0.0', { dependencies: { zed: '1' } });
      install('node_modules/zed', '1.0.0');
      expect([await run(['mid']), await run(['mid'])]).toEqual(['built', 'hit']);
      expect(await run(['mid', 'zed'])).toBe('built');
    });

    it('misses once a dependency of a custom entry is upgraded or kept bare', async () => {
      const { mem, install, run } = setup({
        build: 'package',
        version: '1.0.0',
        custom: { file: '/ws/vendor/lib/esm/index.js', esm: true },
      });
      mem.setFile('/ws/vendor/lib/package.json', '{"dependencies":{"tiny":"1"}}');
      mem.setFile('/ws/vendor/lib/esm/package.json', '{"type":"module"}');
      install('node_modules/tiny', '1.0.0');
      expect([await run(), await run()]).toEqual(['built', 'hit']);

      install('node_modules/tiny', '1.0.1');
      expect([await run(), await run()]).toEqual(['built', 'hit']);
      expect(await run(['tiny'])).toBe('built');
    });

    describe('damaged entries', () => {
      const META = '/cache/browser-lib.meta.json';
      const damage = {
        'truncated metadata': (mem: ReturnType<typeof createMemoryIo>) =>
          mem.setFile(META, mem.readText(META).slice(0, 40)),
        'a missing cached file': (mem: ReturnType<typeof createMemoryIo>) =>
          mem.remove(`/cache/browser-lib/${JSON.parse(mem.readText(META)).files[0]}`),
      };

      it.each(Object.entries(damage))('rebuilds %s, says so once, then hits', async (_, harm) => {
        const { mem, install, run } = setup();
        install('node_modules/lib', '1.0.0');
        expect([await run(), await run()]).toEqual(['built', 'hit']);

        harm(mem);
        vi.mocked(logger.info).mockClear();
        expect(await run()).toBe('built');
        expect(vi.mocked(logger.info).mock.calls).toEqual([
          [expect.stringMatching(/^Cached browser-lib shared bundle is damaged/)],
        ]);
        expect(await run()).toBe('hit');
      });
    });
  });

  // A shared bundle leaves bare what its bareImports name, and nothing else: no Node built-ins.
  it.each([
    { title: 'a browser bundle gets no Node built-ins', platform: 'browser' as const },
    { title: 'a node bundle gets no Node built-ins', platform: 'node' as const },
  ])('$title', async ({ platform }) => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const config = makeConfig();

    await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      planOf(
        {
          foo: {
            packageName: 'foo',
            singleton: true,
            strictVersion: false,
            requiredVersion: '^1.0.0',
            version: '1.0.0',
            build: 'package',
            custom: { file: 'foo/index.js', esm: true },
          },
        },
        ['rxjs'],
        { ...BUILD_OPTIONS, platform }
      ),
      config,
      makeFedOptions()
    );

    const bareImports = adapter.calls.setup[0]!.options.bareImports;
    expect(bareImports).toEqual(['rxjs']);
  });

  it('resolves an inferred package through the injected repository', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const repo: PackageJsonRepository = {
      findDepPackageJson: () => '/ws/node_modules/foo/package.json',
      readJson: () => ({ version: '2.0.0', type: 'module', module: './index.mjs' }),
      exists: () => false,
    };
    const sharedBundles: Record<string, FlatEntry> = {
      foo: {
        packageName: 'foo',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^2.0.0',
        version: '2.0.0',
        chunks: false,
        build: 'package',
        packageJson: '/ws/node_modules/foo/package.json',
      },
    };

    const result = await bundleSharedCore(
      { io: mem, repo, adapter },
      planOf(sharedBundles),
      makeConfig(),
      makeFedOptions()
    );

    expect(result.entries).toEqual({ foo: { foo: expect.any(String) } });
  });

  it.each(['browser', 'node'] as const)(
    'bundles the exports condition of a %s bundle',
    async platform => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ io: mem });
      const repo: PackageJsonRepository = {
        findDepPackageJson: () => '/ws/node_modules/foo/package.json',
        readJson: () => ({
          version: '2.0.0',
          exports: { '.': { node: './server.js', browser: './client.js' } },
        }),
        exists: () => false,
      };
      const sharedBundles: Record<string, FlatEntry> = {
        foo: {
          packageName: 'foo',
          singleton: true,
          strictVersion: false,
          requiredVersion: '^2.0.0',
          version: '2.0.0',
          chunks: false,
          build: 'package',
          packageJson: '/ws/node_modules/foo/package.json',
        },
      };

      await bundleSharedCore(
        { io: mem, repo, adapter },
        planOf(sharedBundles, [], { ...BUILD_OPTIONS, platform }),
        makeConfig(),
        makeFedOptions()
      );

      const file = platform === 'node' ? 'server.js' : 'client.js';
      expect(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName).toBe(
        path.join('/ws/node_modules/foo', file)
      );
    }
  );

  it('names a shared entry by its content, so the name changes when the bundle changes', async () => {
    const sharedBundles: Record<string, FlatEntry> = {
      foo: {
        packageName: 'foo',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        build: 'package',
        custom: { file: 'foo/index.js', esm: true },
      },
    };

    // Adapter that writes a given body as the entry's bundled content.
    const writingAdapter = (io: IoPort, body: string): NFBuildAdapter => {
      let outdir = '';
      let outName = '';
      return {
        sharedCacheKey: { adapter: 'fake' },
        async setup(_name, opts) {
          outdir = opts.outdir;
          outName = opts.entryPoints[0]!.outName;
        },
        async build() {
          io.writeText(path.join(outdir, outName), body);
          return {
            outputs: [{ fileName: path.join(outdir, outName), kind: 'entry', entry: outName }],
            inputs: [],
          };
        },
        async dispose() {},
      };
    };

    const build = async (body: string) => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const result = await bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter: writingAdapter(mem, body) },
        planOf(sharedBundles),
        makeConfig(),
        makeFedOptions()
      );
      return files(result)[0]!;
    };

    const a = await build('export const x = 1;\n');
    const b = await build('export const x = 2;\n');

    expect(a).toMatch(/^foo\..{10}\.js$/);
    expect(a).toBe(await build('export const x = 1;\n')); // stable for identical content
    expect(a).not.toBe(b); // changes when content changes
  });

  it('routes a CommonJS package through a synthetic named-exports entry', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/n/dayjs/dayjs.min.js', '!function(t,e){module.exports=e()}(this,function(){})');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, FlatEntry> = {
      dayjs: {
        packageName: 'dayjs',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.11.0',
        chunks: false,
        build: 'package',
        custom: { file: '/n/dayjs/dayjs.min.js', esm: false },
      },
    };

    await bundleSharedCore(
      {
        io: mem,
        repo: emptyRepo,
        adapter,
        evaluateModule: () => ({ isDayjs: () => {}, extend: () => {} }),
      },
      planOf(sharedBundles),
      makeConfig(),
      makeFedOptions()
    );

    const entryPoint = adapter.calls.setup[0]!.options.entryPoints[0]!;
    // Named after the hashed outName (dayjs.<hash>.js), so packages that normalize to the
    // same identifier can't clobber each other's synthetic entry.
    expect(path.dirname(entryPoint.fileName)).toBe(
      path.join('/cache', 'shared', '.nf-cjs-entries')
    );
    expect(path.basename(entryPoint.fileName)).toMatch(/^dayjs\..+\.js$/);
    const synthetic = mem.readText(entryPoint.fileName);
    expect(synthetic).toContain('import _nfModule from "/n/dayjs/dayjs.min.js";');
    expect(synthetic).toContain('as isDayjs');
  });

  // The root says ES module, the file's own folder says CommonJS.
  it('wraps a CommonJS file of an ES module package, imported with its extension', async () => {
    const script = '/ws/node_modules/foo/cjs/bar.js';
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/ws/node_modules/foo/package.json', '{"version":"1.0.0","type":"module"}')
      .setFile('/ws/node_modules/foo/cjs/package.json', '{"type":"commonjs"}')
      .setFile(script, 'exports.named = 1;');
    const adapter = createFakeBuildAdapter({ io: mem });

    await bundleSharedCore(
      {
        io: mem,
        repo: createPackageJsonRepository(mem),
        adapter,
        evaluateModule: () => ({ named: 1 }),
      },
      planOf({
        'foo/cjs/bar.js': {
          packageName: 'foo',
          singleton: true,
          strictVersion: false,
          requiredVersion: '^1.0.0',
          version: '1.0.0',
          chunks: false,
          build: 'package',
          packageJson: '/ws/node_modules/foo/package.json',
        },
      }),
      makeConfig(),
      makeFedOptions()
    );

    const { fileName } = adapter.calls.setup[0]!.options.entryPoints[0]!;
    expect(mem.readText(fileName)).toContain('as named');
  });

  it.each([
    ['index', 'index.js'],
    ['lib', 'lib/index.js'],
    ['./lib/index', 'lib/index.js'],
    ['dist/foo.min', 'dist/foo.min.js'],
  ])("wraps a CommonJS package whose main is '%s'", async (main, file) => {
    const script = `/ws/node_modules/foo/${file}`;
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/ws/node_modules/foo/package.json', JSON.stringify({ version: '1.0.0', main }))
      .setFile(script, 'exports.named = 1;');
    const adapter = createFakeBuildAdapter({ io: mem });
    const evaluateModule = vi.fn(() => ({ named: 1 }));

    await bundleSharedCore(
      { io: mem, repo: createPackageJsonRepository(mem), adapter, evaluateModule },
      planOf({
        foo: {
          packageName: 'foo',
          singleton: true,
          strictVersion: false,
          requiredVersion: '^1.0.0',
          version: '1.0.0',
          chunks: false,
          build: 'package',
          packageJson: '/ws/node_modules/foo/package.json',
        },
      }),
      makeConfig(),
      makeFedOptions()
    );

    expect(evaluateModule).toHaveBeenCalledWith(path.resolve(script), expect.any(Function));
    const { fileName } = adapter.calls.setup[0]!.options.entryPoints[0]!;
    expect(mem.readText(fileName)).toContain('as named');
  });

  it('routes an __esModule CommonJS package of a node build through its namespace', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile(
        '/n/rxjs/dist/cjs/index.js',
        'Object.defineProperty(exports, "__esModule", { value: true });'
      );
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, FlatEntry> = {
      rxjs: {
        packageName: 'rxjs',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^7.0.0',
        version: '7.8.2',
        chunks: false,
        build: 'package',
        custom: { file: '/n/rxjs/dist/cjs/index.js', esm: false },
      },
    };

    await bundleSharedCore(
      {
        io: mem,
        repo: emptyRepo,
        adapter,
        evaluateModule: () => ({ __esModule: true, Observable: class {} }),
      },
      planOf(sharedBundles, [], { ...BUILD_OPTIONS, platform: 'node' }),
      makeConfig(),
      makeFedOptions()
    );

    const synthetic = mem.readText(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName);
    expect(synthetic).toContain('import * as _nfModule from "/n/rxjs/dist/cjs/index.js";');
    expect(synthetic).toContain('_nf0 as Observable');
  });

  it('leaves an ESM package on its original entry and never evaluates it', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/n/rxjs/dist/esm/index.js', `export { Observable } from './internal/Observable';`);
    const adapter = createFakeBuildAdapter({ io: mem });
    const evaluate = vi.fn(() => ({}));
    const sharedBundles: Record<string, FlatEntry> = {
      rxjs: {
        packageName: 'rxjs',
        singleton: true,
        strictVersion: false,
        requiredVersion: '^7.0.0',
        version: '7.8.0',
        chunks: false,
        build: 'package',
        custom: { file: '/n/rxjs/dist/esm/index.js', esm: true },
      },
    };

    await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter, evaluateModule: evaluate },
      planOf(sharedBundles),
      makeConfig(),
      makeFedOptions()
    );

    expect(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName).toBe(
      '/n/rxjs/dist/esm/index.js'
    );
    expect(evaluate).not.toHaveBeenCalled();
  });

  const fooWith = (extra: Partial<FlatEntry> = {}): Record<string, FlatEntry> => ({
    foo: {
      packageName: 'foo',
      singleton: true,
      strictVersion: false,
      requiredVersion: '^2.0.0',
      version: '2.0.0',
      chunks: false,
      build: 'package',
      packageJson: '/ws/node_modules/foo/package.json',
      ...extra,
    },
  });

  const repoAtVersion = (version: string): PackageJsonRepository => ({
    findDepPackageJson: () => '/ws/node_modules/foo/package.json',
    readJson: () => ({ version, type: 'module', module: './index.mjs' }),
    exists: () => false,
  });

  const cachedBuild = async (
    mem: ReturnType<typeof createMemoryIo>,
    version: string,
    sharedBundles: Record<string, FlatEntry> = fooWith(),
    sharedCacheKey: SharedCacheKey = { adapter: 'fake' },
    buildOptions = BUILD_OPTIONS
  ) => {
    const adapter = { ...createFakeBuildAdapter({ io: mem }), sharedCacheKey };
    const result = await bundleSharedCore(
      { io: mem, repo: repoAtVersion(version), adapter },
      planOf(sharedBundles, [], buildOptions),
      makeConfig(),
      makeFedOptions()
    );
    return { adapter, result };
  };

  // Both styles rebuild on an installed-version bump, since the bytes follow the install. The record's
  // version comes from the config at assembly, never from the cache.
  const CONFIG_STYLES: Array<[string, (installed: string) => string]> = [
    ['unpinned', installed => installed],
    // Pinned apart from both installs, so the pin alone never decides a hit.
    ['pinned 1.9.0', () => '1.9.0'],
  ];

  describe.each(CONFIG_STYLES)('installed-version invalidation, %s', (_label, recordVersion) => {
    const at = (installed: string) => fooWith({ version: recordVersion(installed) });

    it('re-uses the cached shared bundle when the installed version is unchanged', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', at('2.0.0'));
      const { adapter, result } = await cachedBuild(mem, '2.0.0', at('2.0.0'));

      expect(adapter.calls.setup).toHaveLength(0);
      expect(Object.keys(result.entries)).toEqual(['foo']);
    });

    it('rebuilds when the installed version changed', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', at('2.0.0'));
      const { adapter, result } = await cachedBuild(mem, '2.0.1', at('2.0.1'));

      expect(adapter.calls.setup).toHaveLength(1);
      expect(Object.keys(result.entries)).toEqual(['foo']);
    });
  });

  it('returns the same entries from a hit as from the fresh build', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

    const fresh = await cachedBuild(mem, '2.0.0');
    const hit = await cachedBuild(mem, '2.0.0');

    expect(hit.adapter.calls.setup).toHaveLength(0);
    expect(hit.result.entries).toEqual(fresh.result.entries);
  });

  // Each file is named after its own entry's stem, so a pairing by position would show here.
  it('maps each specifier of a pool to its own file, a custom entry listed first', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const env: FlatEntry = {
      ...fooWith().foo!,
      packageName: 'env',
      packageJson: undefined,
      custom: { file: 'vendor/env.js', esm: true },
    };
    const repo: PackageJsonRepository = {
      ...repoAtVersion('2.0.0'),
      readJson: () => ({
        version: '2.0.0',
        type: 'module',
        exports: { '.': './index.mjs', './extra': './extra.mjs' },
      }),
    };

    const result = await bundleSharedCore(
      { io: mem, repo, adapter },
      planOf({ env, ...fooWith(), 'foo/extra': fooWith().foo! }),
      makeConfig(),
      makeFedOptions()
    );

    expect(adapter.calls.setup[0]!.options.entryPoints).toHaveLength(3);
    expect(result.entries).toEqual({
      env: { env: expect.stringMatching(/^env\.[\w-]{10}\.js$/) },
      foo: {
        foo: expect.stringMatching(/^foo\.[\w-]{10}\.js$/),
        'foo/extra': expect.stringMatching(/^foo_extra\.[\w-]{10}\.js$/),
      },
    });
  });

  describe('adapter cache key invalidation', () => {
    const key = (sourcemap: boolean): SharedCacheKey => ({
      adapter: 'fake@1.0.0',
      options: { sourcemap },
    });

    it('re-uses the cached shared bundle when the adapter key is unchanged', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', fooWith(), key(true));
      const { adapter } = await cachedBuild(mem, '2.0.0', fooWith(), key(true));

      expect(adapter.calls.setup).toHaveLength(0);
    });

    it('rebuilds when an adapter option changed under an unchanged config', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', fooWith(), key(true));
      const { adapter } = await cachedBuild(mem, '2.0.0', fooWith(), key(false));

      expect(adapter.calls.setup).toHaveLength(1);
    });
  });

  // A bundle cached without chunks would be replayed with no chunk list (core#216).
  it("rebuilds when the bundle's chunks setting changed under an unchanged config", async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

    await cachedBuild(mem, '2.0.0', fooWith(), undefined, { ...BUILD_OPTIONS, chunks: false });
    const { adapter } = await cachedBuild(mem, '2.0.0', fooWith(), undefined, {
      ...BUILD_OPTIONS,
      chunks: true,
    });

    expect(adapter.calls.setup).toHaveLength(1);
  });

  // The checksum never reads sharedMappings, so a mapping's version cannot move the shared cache
  // key.
  it("re-uses the cached shared bundle when only a mapping's version changed", async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const withMappingAt = async (version: string) => {
      const adapter = createFakeBuildAdapter({ io: mem });
      await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf(fooWith()),
        {
          ...makeConfig(),
          sharedMappings: mappingPackages(
            { '@org/a': '/ws/libs/a/index.ts' },
            { '@org/a': { singleton: true, strictVersion: true, requiredVersion: { version } } }
          ),
        },
        makeFedOptions()
      );
      return adapter;
    };

    await withMappingAt('1.0.0');
    const adapter = await withMappingAt('1.0.1');

    expect(adapter.calls.setup).toHaveLength(0);
  });

  // A dev name is never content-hashed, so it must move exactly when the cache key does: one that
  // read more would differ between a cold build and a hit on the same key.
  describe('dev names follow the cache key', () => {
    type Change = { foo?: Partial<FlatEntry>; config?: Partial<NormalizedFederationConfig> };

    const devBuild = async (
      mem: ReturnType<typeof createMemoryIo>,
      change: Change = {},
      sharedCacheKey: SharedCacheKey = { adapter: 'fake' }
    ) => {
      const flat = fooWith(change.foo);
      const adapter = { ...createFakeBuildAdapter({ io: mem }), sharedCacheKey };
      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf(flat),
        { ...makeConfig(), shared: clustered(flat), ...change.config },
        makeFedOptions({ dev: true })
      );
      return { setups: adapter.calls.setup.length, name: files(result)[0]! };
    };
    // A fresh io each time: on a shared one the second build is a hit, so equal names prove nothing.
    const freshIo = () => createMemoryIo().setFile(ROOT_PKG, '{}');

    it.each<[string, Change]>([
      [
        'a mapping is added',
        { config: { sharedMappings: mappingPackages({ '@org/a': '/ws/libs/a/index.ts' }) } },
      ],
      ['an exposed module is added', { config: { exposes: { './Cmp': { file: '/ws/cmp.ts' } } } }],
      ['the remote is renamed', { config: { name: 'other' } }],
      ['singleton is toggled', { foo: { singleton: false } }],
    ])('gives a cold build the name a hit returns when %s', async (_, change) => {
      const mem = freshIo();
      const before = await devBuild(mem);
      const hit = await devBuild(mem, change);
      const fresh = await devBuild(freshIo(), change);

      expect(before.name).toMatch(/^foo\.[\w-]{10}-dev\.js$/);
      expect(hit).toEqual({ setups: 0, name: before.name });
      expect(fresh).toEqual({ setups: 1, name: before.name });
    });

    // Without this row, a name hashed from a constant would pass the rows above.
    it('renames when a change the cache key reads rebuilds the bundle', async () => {
      const mem = freshIo();
      const before = await devBuild(mem);
      const after = await devBuild(mem, {}, { adapter: 'fake', options: { x: 1 } });

      expect(after.setups).toBe(1);
      expect(after.name).not.toBe(before.name);
    });
  });

  // A cached bundle holds its chunk imports as written: relative, or bare.
  describe('chunk naming invalidation', () => {
    const flaggedBuild = async (mem: ReturnType<typeof createMemoryIo>, relative: boolean) => {
      const adapter = createFakeBuildAdapter({ io: mem });
      const config = makeConfig();
      await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf(fooWith()),
        { ...config, chunkFiles: { ...config.chunkFiles, relative } },
        makeFedOptions()
      );
      return adapter;
    };

    it('re-uses the cached shared bundle when chunkFiles.relative is unchanged', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await flaggedBuild(mem, false);
      const adapter = await flaggedBuild(mem, false);

      expect(adapter.calls.setup).toHaveLength(0);
    });

    it('rebuilds when chunkFiles.relative changed under an unchanged config', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await flaggedBuild(mem, true);
      const adapter = await flaggedBuild(mem, false);

      expect(adapter.calls.setup).toHaveLength(1);
    });

    // A cached bundle holds its chunks under their file names, so a new file prefix must miss.
    it('keys each file prefix apart, the default not at all', () => {
      const key = (chunkFiles: ChunkFilesConfig) =>
        getChecksumCore(
          createMemoryIo(),
          '/ws',
          clustered(fooWith()),
          { ...DEFAULT_CHUNK_FILES, ...chunkFiles },
          '0',
          '',
          {},
          {},
          {}
        );

      const keys = [key({}), key({ prefix: 'c.' }), key({ prefix: '' })];
      expect(new Set(keys).size).toBe(keys.length);
      expect(key({ prefix: 'chunk-' })).toBe(key({}));
    });
  });

  describe('adapter lifecycle', () => {
    it('disposes the bundle when its build fails, and rethrows the build error', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({
        results: () => {
          throw new Error('boom');
        },
      });

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith()),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow('boom');
      // By name: a bare dispose() would tear down every other bundle's context too.
      expect(adapter.calls.dispose).toEqual([BUILD_OPTIONS.bundleName]);
    });

    // A failed setup leaves no context, and the angular-adapter's dispose throws on an unknown
    // name, which would hide the setup error.
    it('does not dispose a bundle whose setup failed', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const fake = createFakeBuildAdapter();
      const adapter = {
        ...fake,
        setup: async () => {
          throw new Error('setup failed');
        },
      };

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith()),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow('setup failed');
      expect(fake.calls.dispose).toEqual([]);
    });

    // Shared bundles build in parallel, so an unnamed failure cannot be told apart from its siblings'.
    it('names the failing package', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({
        results: () => {
          throw new Error('boom');
        },
      });
      vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith()),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow('boom');
      expect(error).toHaveBeenCalledWith("Error bundling shared package 'foo'");
    });

    it('names every package of a failing pool', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({
        results: () => {
          throw new Error('boom');
        },
      });
      vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const foo = fooWith().foo!;

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf({ foo, bar: { ...foo, packageName: 'bar' } }),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow('boom');
      expect(error).toHaveBeenCalledWith("Error bundling shared packages 'foo', 'bar'");
    });
  });

  // A linked lib rebuilds under a fixed version, so the installed version cannot invalidate
  // it — the content signal is the only thing standing between an edit and a stale bundle.
  // Independent of whether the adapter watches linked deps: that only decides whether the
  // edit is noticed live, never whether the next build is correct.
  describe('linked-content invalidation', () => {
    const linkedAt = (dir: string): PackageJsonRepository => ({
      findDepPackageJson: () => `${dir}/package.json`,
      readJson: () => ({ version: '2.0.0', type: 'module', module: './index.mjs' }),
      exists: () => false,
    });

    const build = async (mem: ReturnType<typeof createMemoryIo>, dir: string) => {
      const adapter = createFakeBuildAdapter({ io: mem });
      const result = await bundleSharedCore(
        { io: mem, repo: linkedAt(dir), adapter },
        planOf(fooWith()),
        makeConfig(),
        makeFedOptions()
      );
      return { adapter, result };
    };

    // npm-linked: node_modules/foo -> /dev/foo, a checkout outside any node_modules tree.
    const linked = () =>
      createMemoryIo()
        .setFile(ROOT_PKG, '{}')
        .setSymlink('/ws/node_modules/foo', '/dev/foo')
        .setFile('/dev/foo/index.mjs', 'v1')
        .setMtime('/dev/foo/index.mjs', 100);

    it('re-uses the cached shared bundle when the linked source is untouched', async () => {
      const mem = linked();

      await build(mem, '/ws/node_modules/foo');
      const { adapter } = await build(mem, '/ws/node_modules/foo');

      expect(adapter.calls.setup).toHaveLength(0);
    });

    it('rebuilds when the linked source changed under an unchanged version', async () => {
      const mem = linked();

      await build(mem, '/ws/node_modules/foo');
      mem.setFile('/dev/foo/index.mjs', 'v2').setMtime('/dev/foo/index.mjs', 200);
      const { adapter } = await build(mem, '/ws/node_modules/foo');

      expect(adapter.calls.setup).toHaveLength(1);
    });

    // The signal is the package's, so a secondary takes it too; looked up by specifier it would
    // find none and keep its dev name across the edit.
    it("gives a linked package's secondary a new dev name after an edit", async () => {
      const mem = linked();
      const repo: PackageJsonRepository = {
        ...linkedAt('/ws/node_modules/foo'),
        readJson: () => ({
          version: '2.0.0',
          type: 'module',
          exports: { '.': './index.mjs', './extra': './extra.mjs' },
        }),
      };
      const devName = async () => {
        const adapter = createFakeBuildAdapter({ io: mem });
        await bundleSharedCore(
          { io: mem, repo, adapter },
          planOf({ ...fooWith(), 'foo/extra': fooWith().foo! }),
          makeConfig(),
          makeFedOptions({ dev: true })
        );
        const { entryPoints } = adapter.calls.setup[0]!.options;
        return entryPoints.find(ep => ep.outName.startsWith('foo_extra.'))!.outName;
      };

      const before = await devName();
      mem.setFile('/dev/foo/index.mjs', 'v2').setMtime('/dev/foo/index.mjs', 200);

      expect(await devName()).not.toBe(before);
    });

    // The mirror of the above: under pnpm's default linker
    // node_modules/foo is a symlink too, but into the virtual store. Its bytes cannot move
    // under a fixed version, so touching it must not cost a rebuild.
    it('does not rebuild when a pnpm-installed dep is touched', async () => {
      const store = '/ws/node_modules/.pnpm/foo@2.0.0/node_modules/foo';
      const mem = createMemoryIo()
        .setFile(ROOT_PKG, '{}')
        .setSymlink('/ws/node_modules/foo', store)
        .setFile(`${store}/index.mjs`, 'v1')
        .setMtime(`${store}/index.mjs`, 100);

      await build(mem, '/ws/node_modules/foo');
      mem.setMtime(`${store}/index.mjs`, 200);
      const { adapter } = await build(mem, '/ws/node_modules/foo');

      expect(adapter.calls.setup).toHaveLength(0);
    });
  });

  // core#233: a custom entry always carries its own version, so the installed one moves nothing.
  describe('record version of a custom entry', () => {
    const custom = fooWith({
      version: '1.9.0',
      packageJson: undefined,
      custom: { file: 'foo/locale.js', esm: true },
    });

    it('keeps its own version and reads no install', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.3.4', custom);
      const { adapter } = await cachedBuild(mem, '2.3.5', custom);

      expect(adapter.calls.setup).toHaveLength(0);
    });
  });

  describe('bundler chunks', () => {
    afterEach(() => vi.restoreAllMocks());

    // The files core marked as chunks, from what the adapter reported.
    const chunksOf = (result: SharedBundleResult) =>
      result.outputFiles.filter(f => f.chunk).map(f => f.fileName);

    // The adapter emits the entry plus a chunk it imports; the entry keeps its pre-hash name so
    // the chunk rename shows up in the text the entry hash is then taken from.
    const chunkedBuild = async (
      mem: ReturnType<typeof createMemoryIo>,
      chunkText: string,
      opts: {
        integrityHashes?: boolean;
        platform?: 'browser' | 'node';
        asset?: boolean;
        entryText?: string;
        chunks?: boolean;
        bare?: boolean;
      } = {}
    ) => {
      const adapter: FakeBuildAdapter = createFakeBuildAdapter({
        results: name => {
          const setup = [...adapter.calls.setup].reverse().find(s => s.name === name)!;
          const entry = path.join(setup.options.outdir, setup.options.entryPoints[0]!.outName);
          const chunk = path.join(setup.options.outdir, 'chunk-AAAAAAAA.js');
          mem.setFile(entry, opts.entryText ?? `export * from './chunk-AAAAAAAA.js';\n`);
          mem.setFile(chunk, chunkText);
          mem.setFile(`${chunk}.map`, '{"version":3}');
          if (!opts.asset) {
            return [{ fileName: entry }, { fileName: chunk }, { fileName: `${chunk}.map` }];
          }
          const asset = path.join(setup.options.outdir, 'foo.css');
          mem.setFile(asset, '.foo{}');
          return [
            { fileName: entry },
            { fileName: chunk },
            { fileName: `${chunk}.map` },
            { fileName: asset },
          ];
        },
      });
      const config = makeConfig();
      config.features.integrityHashes = !!opts.integrityHashes;
      config.chunkFiles = { ...config.chunkFiles, relative: !opts.bare };
      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf(fooWith(), [], {
          ...BUILD_OPTIONS,
          chunks: opts.chunks ?? true,
          platform: opts.platform ?? 'browser',
        }),
        config,
        makeFedOptions()
      );
      return Object.assign(result, { adapter });
    };

    it('publishes a chunk under a name derived from its content', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n');

      const [chunk] = chunksOf(result);
      expect(mem.isFile(path.join('/ws/dist', chunk!))).toBe(true);
      expect(mem.isFile(path.join('/ws/dist', `${chunk}.map`))).toBe(true);
      expect(mem.isFile('/ws/dist/chunk-AAAAAAAA.js')).toBe(false);

      const entry = mem.readText(path.join('/ws/dist', files(result)[0]!));
      expect(entry).toBe(`export * from './${chunk}';\n`);
    });

    it('imports chunks by bare stem under chunkFiles.relative: false', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', { bare: true });

      const [chunk] = chunksOf(result);
      const entry = mem.readText(path.join('/ws/dist', files(result)[0]!));
      expect(entry).toBe(`export * from '${chunk!.slice(0, -3)}';\n`);
    });

    it('follows a backtick chunk import and leaves a relative CSS import as written', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', {
        entryText: "import'./foo.css';export const l=()=>import(`./chunk-AAAAAAAA.js`);\n",
      });

      const [chunk] = chunksOf(result);
      const entry = mem.readText(path.join('/ws/dist', files(result)[0]!));
      expect(entry).toContain(`import(\`./${chunk}\`)`);
      expect(entry).toContain("import'./foo.css'");
      expect(entry).not.toContain('AAAAAAAA');
    });

    it('names a chunk after its content and publishes no record for it', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n');

      const [chunk] = chunksOf(result);
      expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
      expect(chunk).not.toBe('chunk-AAAAAAAA.js');
      expect(mem.isFile(path.join('/ws/dist', chunk!))).toBe(true);
      expect(Object.keys(result.entries.foo!)).toEqual(['foo']);
    });

    // A worker is loaded by URL, not imported: the adapter reports it as an asset, and core never
    // renames an asset.
    it('keeps the name of a script reported as an asset, and updates its chunk imports', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const workerText = "import './chunk-AAAAAAAA.js';\n";
      const adapter: FakeBuildAdapter = createFakeBuildAdapter({
        results: name => {
          const { options } = [...adapter.calls.setup].reverse().find(s => s.name === name)!;
          const entry = path.join(options.outdir, options.entryPoints[0]!.outName);
          const worker = path.join(options.outdir, 'chunk-WORKER01.js');
          const chunk = path.join(options.outdir, 'chunk-AAAAAAAA.js');
          mem.setFile(entry, "new Worker(new URL('./chunk-WORKER01.js', import.meta.url));\n");
          mem.setFile(worker, workerText);
          mem.setFile(chunk, 'export const a = 1;\n');
          return [
            { fileName: entry },
            { fileName: worker, kind: 'asset' },
            { fileName: chunk, kind: 'chunk' },
          ];
        },
      });

      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf(fooWith(), [], { ...BUILD_OPTIONS, chunks: true }),
        makeConfig(),
        makeFedOptions()
      );

      const written = result.outputFiles.map(f => f.fileName);
      expect(written).toContain('chunk-WORKER01.js');
      const [chunk] = result.outputFiles.filter(f => f.chunk);
      expect(mem.readText('/ws/dist/chunk-WORKER01.js')).toBe(`import './${chunk!.fileName}';\n`);
      expect(chunk!.fileName).not.toBe('chunk-AAAAAAAA.js');
      const entry = mem.readText(path.join('/ws/dist', files(result)[0]!));
      expect(entry).toContain("new URL('./chunk-WORKER01.js'");
    });

    // The entry's import follows the rename whatever `chunks` says; the record's chunk list
    // names it once remoteEntry.json is assembled.
    it('renames the import of a chunk a bundle told not to split emits', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', {
        chunks: false,
        bare: true,
      });

      const [chunk] = chunksOf(result);
      const entry = mem.readText(path.join('/ws/dist', files(result)[0]!));
      expect(entry).toBe(`export * from '${chunk!.slice(0, -3)}';\n`);
    });

    // A bundler may import one entry from another. Only reported chunks are renamed or made bare:
    // an entry is published under its own name, so it is never a chunk.
    it('leaves an import of another entry relative and unlisted', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter: FakeBuildAdapter = createFakeBuildAdapter({
        results: name => {
          const { options } = [...adapter.calls.setup].reverse().find(s => s.name === name)!;
          // By name: setup receives the entries sorted by outName, not in config order.
          const [a, b] = ['foo', 'bar'].map(name => {
            const ep = options.entryPoints.find(e => e.outName.startsWith(name))!;
            return path.join(options.outdir, ep.outName);
          });
          mem.setFile(a!, `export * from './${path.basename(b!)}';\n`);
          mem.setFile(b!, 'export const b = 1;\n');
          return [{ fileName: a! }, { fileName: b! }];
        },
      });
      const config = makeConfig();
      config.chunkFiles = { ...config.chunkFiles, relative: false };

      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf({ ...fooWith(), bar: fooWith().foo! }, [], { ...BUILD_OPTIONS, chunks: true }),
        config,
        makeFedOptions({ dev: true })
      );

      const [a, b] = files(result);
      expect(Object.keys(result.entries.foo!)).toEqual(['foo', 'bar']);
      expect(chunksOf(result)).toEqual([]);
      expect(mem.readText(path.join('/ws/dist', a!))).toBe(`export * from './${b}';\n`);
    });

    // A production entry is renamed after its bytes, so an entry that imports it, or a cycle of
    // two, must follow the new name: the bundler wrote the old one.
    it.each([
      ['a re-export', (b: string) => `export * from './${b}';\n`, false],
      ['a static import', (b: string) => `import './${b}';\n`, false],
      ['a dynamic import', (b: string) => `export const l = () => import('./${b}');\n`, false],
      ['a cycle', (b: string) => `export const l = () => import('./${b}');\n`, true],
    ])('points %s of another entry at its production name', async (_, aText, cycle) => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter: FakeBuildAdapter = createFakeBuildAdapter({
        results: name => {
          const { options } = [...adapter.calls.setup].reverse().find(s => s.name === name)!;
          const [a, b] = ['foo', 'bar'].map(name => {
            const ep = options.entryPoints.find(e => e.outName.startsWith(name))!;
            return path.join(options.outdir, ep.outName);
          });
          mem.setFile(a!, aText(path.basename(b!)));
          mem.setFile(
            b!,
            cycle ? `export const l = () => import('./${path.basename(a!)}');\n` : 'export {};\n'
          );
          return [{ fileName: a! }, { fileName: b! }];
        },
      });

      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf({ ...fooWith(), bar: fooWith().foo! }, [], { ...BUILD_OPTIONS, chunks: true }),
        makeConfig(),
        makeFedOptions({ dev: false })
      );

      const [a, b] = files(result);
      expect([a, b]).toEqual([
        expect.stringMatching(/^foo\.[\w-]{10}\.js$/),
        expect.stringMatching(/^bar\.[\w-]{10}\.js$/),
      ]);
      expect(mem.readText(path.join('/ws/dist', a!))).toBe(aText(b!));
      if (cycle) {
        expect(mem.readText(path.join('/ws/dist', b!))).toBe(
          `export const l = () => import('./${a}');\n`
        );
      }
    });

    // core#177: the list adapters copy from, and the one integrity is computed over.
    it('reports every written file with the platform of its bundle', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', { platform: 'node' });

      const [chunk] = chunksOf(result);
      expect(result.outputFiles.map(f => f.fileName).sort()).toEqual(
        [files(result)[0]!, chunk!, `${chunk}.map`].sort()
      );
      expect(result.outputFiles.every(f => f.platform === 'node')).toBe(true);
      for (const { fileName } of result.outputFiles) {
        expect(mem.isFile(path.join('/ws/dist', fileName))).toBe(true);
      }
    });

    it('keeps the integrity keys equal to the written scripts', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', {
        integrityHashes: true,
      });

      expect(Object.keys(result.integrity!).sort()).toEqual(
        result.outputFiles
          .map(f => f.fileName)
          .filter(f => f.endsWith('.js'))
          .sort()
      );
    });

    // A warm build is the common case, so a node bundle's cache hit must not turn into browser:
    // its built-ins would then be reported.
    it.each(['browser', 'node'] as const)(
      'reports the same files and integrity on a cache hit as on the fresh build (%s)',
      async platform => {
        const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
        const opts = { integrityHashes: true, platform };

        const fresh = await chunkedBuild(mem, 'export const a = 1;\n', opts);
        const cached = await chunkedBuild(mem, 'export const a = 1;\n', opts);

        expect(cached.adapter.calls.build).toHaveLength(0);
        expect(cached.outputFiles).toEqual(fresh.outputFiles);
        expect(cached.outputFiles.every(f => f.platform === platform)).toBe(true);
        expect(cached.integrity).toEqual(fresh.integrity);
      }
    );

    it('rejects a relative fileName from the adapter', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ results: [{ fileName: 'foo.js' }] });

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith(), [], { ...BUILD_OPTIONS, chunks: true }),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow("NFBuildAdapter.build returned a relative fileName 'foo.js'");
    });

    // Core reads every file from the bundle's folder by base name, renames and copies it: a file
    // never written, or written into a subfolder, would end in a bare ENOENT.
    it.each([
      ['not written', (outdir: string) => path.join(outdir, 'chunk-AAAAAAAA.js'), false],
      [
        'in a subfolder',
        (outdir: string) => path.join(outdir, 'assets', 'chunk-AAAAAAAA.js'),
        true,
      ],
    ])('rejects a reported file %s', async (_case, chunkPath, write) => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter: FakeBuildAdapter = createFakeBuildAdapter({
        results: () => {
          const { outdir, entryPoints } = adapter.calls.setup[0]!.options;
          const entry = path.join(outdir, entryPoints[0]!.outName);
          mem.setFile(entry, "export * from './chunk-AAAAAAAA.js';\n");
          if (write) mem.setFile(chunkPath(outdir), 'export const a = 1;\n');
          return [{ fileName: entry }, { fileName: chunkPath(outdir) }];
        },
      });

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith(), [], { ...BUILD_OPTIONS, chunks: true }),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow(/chunk-AAAAAAAA\.js', missing from outdir/);
      expect(mem.exists('/cache/shared.meta.json')).toBe(false);
    });

    it('rejects a reported asset never written', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter: FakeBuildAdapter = createFakeBuildAdapter({
        results: () => {
          const { outdir, entryPoints } = adapter.calls.setup[0]!.options;
          const entry = path.join(outdir, entryPoints[0]!.outName);
          mem.setFile(entry, 'export const a = 1;\n');
          return [{ fileName: entry }, { fileName: path.join(outdir, 'foo.css') }];
        },
      });

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith()),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow(/foo\.css', missing from outdir/);
    });

    // An adapter that names entries itself: taken for a chunk, the entry would be renamed by
    // content and published as one, while remoteEntry.json and the cache name a file never written.
    it('rejects a build that reports no entry for an outName', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
      const adapter = createFakeBuildAdapter({
        io: mem,
        results: () => [
          { fileName: path.join(adapter.calls.setup[0]!.options.outdir, 'foo-abc123.js') },
        ],
      });

      await expect(
        bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith(), [], { ...BUILD_OPTIONS, chunks: true }),
          makeConfig(),
          makeFedOptions()
        )
      ).rejects.toThrow(/reported no output with kind 'entry' and entry 'foo\..*\.js'/);
      expect(mem.exists('/cache/shared.meta.json')).toBe(false);
      expect(notice).not.toHaveBeenCalled();
    });

    // An adapter that names entries itself says which file is which entry through `entry`.
    it.each([true, false])(
      'records an entry the adapter named itself under its final name (dev: %s)',
      async dev => {
        const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
        const adapter: FakeBuildAdapter = createFakeBuildAdapter({
          io: mem,
          results: () => {
            const { outdir, entryPoints } = adapter.calls.setup[0]!.options;
            return [
              { fileName: path.join(outdir, 'foo-abc123.js'), entry: entryPoints[0]!.outName },
            ];
          },
        });

        const result = await bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          planOf(fooWith(), [], { ...BUILD_OPTIONS, chunks: true }),
          makeConfig(),
          makeFedOptions({ dev })
        );

        const outFileName = result.entries.foo!.foo!;
        expect(result.entries).toEqual({ foo: { foo: outFileName } });
        // Core names a production entry after the package and its content, whatever the adapter wrote.
        expect(outFileName).toMatch(dev ? /^foo-abc123\.js$/ : /^foo\.[\w-]{10}\.js$/);
        expect(chunksOf(result)).toEqual([]);
        expect(mem.isFile(path.join('/ws/dist', outFileName))).toBe(true);
      }
    );

    it('recomputes the same integrity on a cache hit whose metadata has none', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const opts = { integrityHashes: true };
      const fresh = await chunkedBuild(mem, 'export const a = 1;\n', opts);
      const metaFile = path.join('/cache', 'shared.meta.json');
      const { integrity: _dropped, ...meta } = JSON.parse(mem.readText(metaFile));
      mem.setFile(metaFile, JSON.stringify(meta));

      const cached = await chunkedBuild(mem, 'export const a = 1;\n', opts);

      expect(cached.adapter.calls.build).toHaveLength(0);
      expect(cached.integrity).toEqual(fresh.integrity);
    });

    it('copies an emitted asset but never publishes or hashes it', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', {
        integrityHashes: true,
        asset: true,
      });

      expect(result.outputFiles.map(f => f.fileName)).toContain('foo.css');
      expect(mem.readText('/ws/dist/foo.css')).toBe('.foo{}');
      expect(files(result)).not.toContain('foo.css');
      expect(Object.keys(result.integrity!)).not.toContain('foo.css');
    });

    it('gives two builds the same chunk name exactly when the chunk bytes agree', async () => {
      const same = await chunkedBuild(
        createMemoryIo().setFile(ROOT_PKG, '{}'),
        'export const a = 1;\n'
      );
      const again = await chunkedBuild(
        createMemoryIo().setFile(ROOT_PKG, '{}'),
        'export const a = 1;\n'
      );
      const other = await chunkedBuild(
        createMemoryIo().setFile(ROOT_PKG, '{}'),
        'export const a = 2;\n'
      );

      expect(chunksOf(same)).toEqual(chunksOf(again));
      expect(chunksOf(same)).not.toEqual(chunksOf(other));
    });
  });

  describe('sourcemaps of content-hashed entries', () => {
    // The adapter writes the entry the way esbuild does with `sourcemap: true`: a trailing
    // sourceMappingURL comment naming the version-based outName, with the map beside it.
    const mappedBuild = async (
      mem: ReturnType<typeof createMemoryIo>,
      opts: { comment?: boolean; map?: boolean } = {}
    ) => {
      const { comment = true, map = true } = opts;
      const adapter: FakeBuildAdapter = createFakeBuildAdapter({
        results: name => {
          const setup = [...adapter.calls.setup].reverse().find(s => s.name === name)!;
          const { outName } = setup.options.entryPoints[0]!;
          const entry = path.join(setup.options.outdir, outName);
          mem.setFile(
            entry,
            `export const foo = 1;\n${comment ? `//# sourceMappingURL=${outName}.map\n` : ''}`
          );
          if (!map) return [{ fileName: entry }];
          mem.setFile(`${entry}.map`, '{"version":3,"sources":["foo.ts"],"mappings":""}');
          return [{ fileName: entry }, { fileName: `${entry}.map` }];
        },
      });
      return bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        planOf(fooWith()),
        makeConfig(),
        makeFedOptions()
      );
    };

    // core#153: the map must not keep its version-based name when the entry is re-hashed.
    it('renames the map with the entry and points the comment at it', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await mappedBuild(mem);

      const outFileName = files(result)[0]!;
      expect(mem.isFile(path.join('/ws/dist', `${outFileName}.map`))).toBe(true);
      expect(mem.readText(path.join('/ws/dist', outFileName))).toContain(
        `//# sourceMappingURL=${outFileName}.map`
      );
      expect(mem.readDir('/ws/dist').filter(f => f.endsWith('.map'))).toEqual([
        `${outFileName}.map`,
      ]);
    });

    // copyFiles runs on the fresh-build path too, so every name in the persisted metadata must
    // exist in the cache dir, and the renamed map must be listed under its new name.
    it('persists the renamed map without tripping the missing-file guard', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await mappedBuild(mem);

      const outFileName = files(result)[0]!;
      const persisted: { files: string[] } = JSON.parse(
        mem.readText(path.join('/cache', 'shared.meta.json'))
      );
      expect(persisted.files).toEqual(expect.arrayContaining([outFileName, `${outFileName}.map`]));
      expect(persisted.files.filter(f => f.endsWith('.map'))).toHaveLength(1);
      for (const file of persisted.files) {
        expect(mem.isFile(path.join('/ws/dist', file))).toBe(true);
      }
    });

    // The comment is left out of the hash, so emitting a map does not change the entry's name.
    it('names the entry the same with or without a sourcemap', async () => {
      const mapped = await mappedBuild(createMemoryIo().setFile(ROOT_PKG, '{}'));
      const plain = await mappedBuild(createMemoryIo().setFile(ROOT_PKG, '{}'), {
        comment: false,
        map: false,
      });

      expect(files(mapped)[0]!).toBe(files(plain)[0]!);
    });
  });

  // core#154: two separate bundles that split out the same module emit one chunk name. With a
  // shared outdir, the first bundle's rename-by-content deleted the file the second still had to
  // read. The barrier holds both builds until each has written its chunk, which forces that order.
  it('lets bundles built side by side emit the same chunk', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const chunk = 'graphql-JY3SKLBK.js';
    let written = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => (release = resolve));

    const sharingAdapter = (): NFBuildAdapter => {
      let outdir = '';
      let outName = '';
      return {
        sharedCacheKey: { adapter: 'fake' },
        async setup(_name, opts) {
          outdir = opts.outdir;
          outName = opts.entryPoints[0]!.outName;
        },
        async build() {
          mem.writeText(path.join(outdir, chunk), 'export const g = 1;\n');
          mem.writeText(path.join(outdir, outName), `import('./${chunk}');\n`);
          if (++written === 2) release();
          await barrier;
          return {
            outputs: [
              { fileName: path.join(outdir, outName), kind: 'entry', entry: outName },
              { fileName: path.join(outdir, chunk), kind: 'chunk' },
            ],
            inputs: [],
          };
        },
        async dispose() {},
      };
    };

    const pkg = (name: string): Record<string, FlatEntry> => ({
      [name]: {
        packageName: name,
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: true,
        build: 'package',
        custom: { file: `/n/${name}/index.js`, esm: true },
      },
    });

    const bundle = (name: string) =>
      bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter: sharingAdapter() },
        planOf(pkg(name), [], { platform: 'browser', bundleName: `${name}-bundle`, chunks: true }),
        makeConfig(),
        makeFedOptions()
      );

    const [a, b] = await Promise.all([bundle('a'), bundle('b')]);

    const chunkOf = (result: typeof a) =>
      result.outputFiles.map(f => f.fileName).find(f => f !== files(result)[0]!)!;
    expect(chunkOf(a)).toBe(chunkOf(b));
    expect(mem.isFile(path.join('/cache', 'a-bundle', chunkOf(a)))).toBe(true);
    expect(mem.isFile(path.join('/cache', 'b-bundle', chunkOf(b)))).toBe(true);
    expect(mem.isFile(path.join('/ws/dist', chunkOf(a)))).toBe(true);
  });
});

// core#195: a secondary published though nothing imports it may import an uninstalled optional
// peer; the bundle fails, and the notice should name that cause next to the Node.js one.
describe('bundleSharedCore error notice', () => {
  const EXPORTS = { '.': './index.js', './*': './*.js' };

  function entry(_entryPoint: string, unreached?: boolean): FlatEntry {
    return {
      singleton: true,
      strictVersion: false,
      requiredVersion: '^1.0.0',
      version: '1.0.0',
      chunks: false,
      build: 'package',
      ...(unreached && { prune: false as const }),
    };
  }

  async function failingBuild(bundles: Record<string, FlatEntry>): Promise<string> {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    // Installed, so every entry point resolves and the bundle reaches the adapter.
    const packageJsonOf = (key: string) =>
      `/ws/node_modules/${inferPackageFromSecondary(key)}/package.json`;
    for (const key of Object.keys(bundles)) {
      mem.setFile(packageJsonOf(key), JSON.stringify({ version: '1.0.0', exports: EXPORTS }));
    }
    const adapter: NFBuildAdapter = {
      ...createFakeBuildAdapter({ io: mem }),
      build: async () => {
        throw new Error('Could not resolve "@pkg/peer"');
      },
    };
    const config = makeConfig();
    const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
    const sharedBundles = Object.fromEntries(
      Object.entries(bundles).map(([key, e]) => [key, { ...e, packageJson: packageJsonOf(key) }])
    );
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await expect(
      bundleSharedCore(
        { io: mem, repo: createPackageJsonRepository(mem), adapter },
        planOf(sharedBundles),
        config,
        makeFedOptions()
      )
    ).rejects.toThrow('Could not resolve');

    const output = notice.mock.calls.map(c => c.join(' ')).join('\n');
    vi.restoreAllMocks();
    return output;
  }

  it('names the packages with a secondary published unreached', async () => {
    const output = await failingBuild({
      '@pkg/browser': entry('@pkg/browser/index.js', true),
      '@pkg/browser/animations': entry('@pkg/browser/animations.js', true),
      rxjs: entry('rxjs/index.js'),
    });

    expect(output).toContain(
      "Entry points of '@pkg/browser' are published though nothing imports them"
    );
    expect(output).toContain(
      "optional peer: leave it out with secondaries.exclude, by its full name such as '@pkg/browser/sub'."
    );
    expect(output).not.toContain("'rxjs'");
    expect(output).toContain('Node.js package');
  });

  // An entry kept by `include` carries the same marker, the main entry ('.') too.
  it('names a package whose included main entry nothing imports', async () => {
    const output = await failingBuild({ '@pkg/testing': entry('@pkg/testing/index.js', true) });

    expect(output).toContain(
      "Entry points of '@pkg/testing' are published though nothing imports them"
    );
  });

  // A custom entry is one file the config names, with no secondaries to publish unreached.
  it('leaves out a custom entry published with prune: false', async () => {
    const output = await failingBuild({
      'my-lib': {
        ...entry('vendor/my-lib.js', true),
        custom: { file: '/ws/vendor/my-lib.js', esm: true },
      },
    });

    expect(output).toContain('Node.js package');
    expect(output).not.toContain('Entry points of');
  });

  it('shows only the Node.js notice when every published entry is imported', async () => {
    const output = await failingBuild({
      '@pkg/browser': entry('@pkg/browser/index.js'),
      rxjs: entry('rxjs/index.js'),
      'rxjs/operators': entry('rxjs/operators/index.js'),
    });

    expect(output).toContain('Node.js package');
    expect(output).toContain('leave it out with fromPackageJson(...).skip([...])');
    expect(output).not.toContain('Entry points of');
  });
});
