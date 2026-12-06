import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { bundleSharedCore, type SharedBundleResult } from './bundle-shared.js';
import { DEFAULT_CHUNK_NAMES, toChunkImport, type ChunkNames } from '../../domain/core/chunk.js';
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
import { DEFAULT_SKIP_LIST, prepareSkipList } from '../../config/default-skip-list.js';
import { shareCore } from '../../config/share-utils.js';
import { logger } from '../../utils/logger.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { createPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import type { IoPort } from '../../domain/utils/io-port.contract.js';
import type { SharedCacheKey, NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import type { NormalizedDependencyConfig } from '../../domain/config/dependency-config.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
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

const emptyRepo: PackageJsonRepository = {
  getPackageJsonFiles: () => [],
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
  };
}

function makeFedOptions(
  overrides: Partial<NormalizedFederationOptions> = {}
): NormalizedFederationOptions {
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    federationConfig: 'federation.config.js',
    tsConfig: 'tsconfig.json',
    dev: false,
    federationCache: { shared: [], cachePath: '/cache' },
    entryPoints: [],
    ...overrides,
  };
}

describe('bundleSharedCore (via injected io, repo and build adapter)', () => {
  it('bundles a package whose packageInfo is already configured', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
      },
    };

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      ['rxjs'],
      BUILD_OPTIONS
    );

    expect(result.shared).toHaveLength(1);
    expect(result.shared[0]).toMatchObject({
      packageName: 'foo',
      version: '1.0.0',
      singleton: true,
      requiredVersion: '^1.0.0',
    });
    expect(result.shared[0]!.outFileName).toMatch(/^foo\..{10}\.js$/);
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
    const pkg = (entryPoint: string): NormalizedDependencyConfig => ({
      singleton: true,
      strictVersion: false,
      requiredVersion: '^1.0.0',
      version: '1.0.0',
      chunks: false,
      platform: 'browser',
      build: 'default',
      packageInfo: { entryPoint, version: '1.0.0', esm: true },
    });

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      { zeta: pkg('zeta/index.js'), alpha: pkg('alpha/index.js') },
      makeConfig(),
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    const entryPoints = adapter.calls.setup[0]!.options.entryPoints;
    expect(entryPoints.map(ep => ep.fileName)).toEqual(['alpha/index.js', 'zeta/index.js']);
    for (const ep of entryPoints) expect(Object.keys(ep)).toEqual(['fileName', 'outName']);
    expect(entryPoints.map(ep => ep.outName)).not.toContain(result.shared[0]!.outFileName);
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
      {
        foo: {
          singleton: true,
          strictVersion: false,
          requiredVersion: '^1.0.0',
          version: '1.0.0',
          chunks: false,
          platform: 'browser',
          build: 'default',
          packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
        },
      },
      config,
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    expect(adapter.calls.setup[0]!.options).not.toHaveProperty('resolveMappingImport');
  });

  // core#156: path.join nested an absolute outputPath under workspaceRoot (/ws/out/dist).
  it('copies to an absolute outputPath on both the fresh and the cached path', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
      },
    };
    const fedOptions = makeFedOptions({ outputPath: '/out/dist' });
    const run = (adapter: FakeBuildAdapter) =>
      bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter },
        sharedBundles,
        makeConfig(),
        fedOptions,
        [],
        BUILD_OPTIONS
      );

    const fresh = await run(createFakeBuildAdapter({ io: mem }));
    const outFile = path.join('/out/dist', fresh.shared[0]!.outFileName);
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
    const fooBundle: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
      },
    };
    const run = (mem: ReturnType<typeof createMemoryIo>, adapter: NFBuildAdapter) =>
      bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter },
        fooBundle,
        makeConfig(),
        makeFedOptions(),
        [],
        BUILD_OPTIONS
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
    // used to surface as '"undefined" is not valid JSON'.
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

    // The package bundled fine, so the "add it to 'skip'" hint would send the user the wrong way.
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
    const SEPARATE = { ...BUILD_OPTIONS, bundleName: 'browser-foo' };
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'separate',
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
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
          sharedBundles,
          { ...makeConfig(), externals: userExternals },
          fedOptions,
          planBareImports,
          SEPARATE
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

    // planSeparate strips foo's own subpaths from the bare imports it passes, so the bytes are the same.
    it('keeps the entry when config.externals gains an entry this plan does not pass', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run([], ['foo/internal'])).toBe(0);
    });
  });

  it('carries a configured pool through to the shared record', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        pool: 'critical',
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
      },
    };

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    expect(result.shared[0]).toMatchObject({
      packageName: 'foo',
      pool: 'critical',
    });
  });

  it('carries preload through to the shared record', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        preload: true,
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
      },
    };

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    expect(result.shared[0]).toMatchObject({ packageName: 'foo', preload: true });
  });

  it('omits pool from the shared record when it is not configured', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
      },
    };

    const result = await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    expect(result.shared[0]).not.toHaveProperty('pool');
    expect(result.shared[0]).not.toHaveProperty('preload');
  });

  // Node built-ins are added only where pruning is off, since then every secondary of a package is
  // bundled, used or not, and one of them may import 'fs'.
  it.each([
    {
      title: 'a browser bundle that keeps unused deps gets the Node built-ins',
      platform: 'browser' as const,
      ignoreUnusedDeps: false,
      builtIns: true,
    },
    {
      title: 'D8: a browser bundle that prunes unused deps gets no Node built-ins',
      platform: 'browser' as const,
      ignoreUnusedDeps: true,
      builtIns: false,
    },
    {
      title: 'a node bundle gets no Node built-ins',
      platform: 'node' as const,
      ignoreUnusedDeps: false,
      builtIns: false,
    },
  ])('$title', async ({ platform, ignoreUnusedDeps, builtIns }) => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const config = makeConfig();
    config.features.ignoreUnusedDeps = ignoreUnusedDeps;

    await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter },
      {
        foo: {
          singleton: true,
          strictVersion: false,
          requiredVersion: '^1.0.0',
          version: '1.0.0',
          platform,
          build: 'default',
          packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
        },
      },
      config,
      makeFedOptions(),
      ['rxjs'],
      { ...BUILD_OPTIONS, platform }
    );

    const bareImports = adapter.calls.setup[0]!.options.bareImports;
    expect(bareImports).toContain('rxjs');
    for (const builtIn of ['fs', 'node:fs', 'path', 'node:path']) {
      expect(bareImports.includes(builtIn)).toBe(builtIns);
    }
  });

  it('resolves an inferred package through the injected repository', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const repo: PackageJsonRepository = {
      getPackageJsonFiles: () => [{ content: {}, directory: '/ws' }],
      findDepPackageJson: () => '/ws/node_modules/foo/package.json',
      readJson: () => ({ version: '2.0.0', type: 'module', module: './index.mjs' }),
      exists: () => false,
    };
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^2.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
      },
    };

    const result = await bundleSharedCore(
      { io: mem, repo, adapter },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    expect(result.shared).toHaveLength(1);
    expect(result.shared[0]).toMatchObject({ packageName: 'foo', version: '2.0.0' });
  });

  it.each(['browser', 'node'] as const)(
    'bundles the exports condition of a %s bundle',
    async platform => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const adapter = createFakeBuildAdapter({ io: mem });
      const repo: PackageJsonRepository = {
        getPackageJsonFiles: () => [{ content: {}, directory: '/ws' }],
        findDepPackageJson: () => '/ws/node_modules/foo/package.json',
        readJson: () => ({
          version: '2.0.0',
          exports: { '.': { node: './server.js', browser: './client.js' } },
        }),
        exists: () => false,
      };
      const sharedBundles: Record<string, NormalizedDependencyConfig> = {
        foo: {
          singleton: true,
          strictVersion: false,
          requiredVersion: '^2.0.0',
          chunks: false,
          // Disagrees with the bundle on purpose: the bundle's platform decides.
          platform: platform === 'node' ? 'browser' : 'node',
          build: 'default',
        },
      };

      await bundleSharedCore(
        { io: mem, repo, adapter },
        sharedBundles,
        makeConfig(),
        makeFedOptions(),
        [],
        { ...BUILD_OPTIONS, platform }
      );

      const file = platform === 'node' ? 'server.js' : 'client.js';
      expect(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName).toBe(
        path.join('/ws/node_modules/foo', file)
      );
    }
  );

  it('names a shared entry by its content, so the name changes when the bundle changes', async () => {
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      foo: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        packageInfo: { entryPoint: 'foo/index.js', version: '1.0.0', esm: true },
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
        sharedBundles,
        makeConfig(),
        makeFedOptions(),
        [],
        BUILD_OPTIONS
      );
      return result.shared[0]!.outFileName;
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
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      dayjs: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.11.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        packageInfo: { entryPoint: '/n/dayjs/dayjs.min.js', version: '1.11.0', esm: false },
      },
    };

    await bundleSharedCore(
      {
        io: mem,
        repo: emptyRepo,
        adapter,
        evaluateModule: () => ({ isDayjs: () => {}, extend: () => {} }),
      },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      BUILD_OPTIONS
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

  it('routes an __esModule CommonJS package of a node build through its namespace', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile(
        '/n/rxjs/dist/cjs/index.js',
        'Object.defineProperty(exports, "__esModule", { value: true });'
      );
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      rxjs: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^7.0.0',
        version: '7.8.2',
        chunks: false,
        platform: 'node',
        build: 'default',
        packageInfo: { entryPoint: '/n/rxjs/dist/cjs/index.js', version: '7.8.2', esm: false },
      },
    };

    await bundleSharedCore(
      {
        io: mem,
        repo: emptyRepo,
        adapter,
        evaluateModule: () => ({ __esModule: true, Observable: class {} }),
      },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      { ...BUILD_OPTIONS, platform: 'node' }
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
    const sharedBundles: Record<string, NormalizedDependencyConfig> = {
      rxjs: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^7.0.0',
        version: '7.8.0',
        chunks: false,
        platform: 'browser',
        build: 'default',
        packageInfo: { entryPoint: '/n/rxjs/dist/esm/index.js', version: '7.8.0', esm: true },
      },
    };

    await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter, evaluateModule: evaluate },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    expect(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName).toBe(
      '/n/rxjs/dist/esm/index.js'
    );
    expect(evaluate).not.toHaveBeenCalled();
  });

  const fooWith = (
    extra: Partial<NormalizedDependencyConfig> = {}
  ): Record<string, NormalizedDependencyConfig> => ({
    foo: {
      singleton: true,
      strictVersion: false,
      requiredVersion: '^2.0.0',
      chunks: false,
      platform: 'browser',
      build: 'default',
      ...extra,
    },
  });

  const repoAtVersion = (version: string): PackageJsonRepository => ({
    getPackageJsonFiles: () => [{ content: {}, directory: '/ws' }],
    findDepPackageJson: () => '/ws/node_modules/foo/package.json',
    readJson: () => ({ version, type: 'module', module: './index.mjs' }),
    exists: () => false,
  });

  const cachedBuild = async (
    mem: ReturnType<typeof createMemoryIo>,
    version: string,
    sharedBundles: Record<string, NormalizedDependencyConfig> = fooWith(),
    sharedCacheKey: SharedCacheKey = { adapter: 'fake' },
    buildOptions = BUILD_OPTIONS
  ) => {
    const adapter = { ...createFakeBuildAdapter({ io: mem }), sharedCacheKey };
    const result = await bundleSharedCore(
      { io: mem, repo: repoAtVersion(version), adapter },
      sharedBundles,
      makeConfig(),
      makeFedOptions(),
      [],
      buildOptions
    );
    return { adapter, result };
  };

  // All three config styles must invalidate on an installed-version bump. `shareAll` and
  // `requiredVersion: 'auto'` leave `version` unset; an explicit range pins it to something that
  // stays constant across the bump — which is exactly how the stale bundle used to survive.
  const CONFIG_STYLES: Array<[string, Record<string, NormalizedDependencyConfig>]> = [
    ['shareAll (no declared version)', fooWith()],
    ["share + requiredVersion 'auto'", fooWith({ requiredVersion: 'auto' })],
    ['share + explicit declared range', fooWith({ version: '^2.0.0' })],
  ];

  describe.each(CONFIG_STYLES)('installed-version invalidation — %s', (_label, sharedBundles) => {
    it('re-uses the cached shared bundle when the installed version is unchanged', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', sharedBundles);
      const { adapter, result } = await cachedBuild(mem, '2.0.0', sharedBundles);

      expect(adapter.calls.setup).toHaveLength(0);
      expect(result.shared[0]).toMatchObject({ packageName: 'foo', version: '2.0.0' });
    });

    it('rebuilds when the installed version changed under an unchanged config', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', sharedBundles);
      const { adapter, result } = await cachedBuild(mem, '2.0.1', sharedBundles);

      expect(adapter.calls.setup).toHaveLength(1);
      expect(result.shared[0]).toMatchObject({ packageName: 'foo', version: '2.0.1' });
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

    // Without the read, the deprecated key would leave the checksum keyless and miss.
    it('reads the deprecated externalsCacheKey when sharedCacheKey is absent', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      await cachedBuild(mem, '2.0.0', fooWith(), key(true));

      const { sharedCacheKey: _, ...fake } = createFakeBuildAdapter({ io: mem });
      const adapter = { ...fake, externalsCacheKey: key(true) };
      await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        fooWith(),
        makeConfig(),
        makeFedOptions(),
        [],
        BUILD_OPTIONS
      );

      expect(adapter.calls.setup).toHaveLength(0);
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

  // A cached bundle holds its chunk imports already rewritten under the prefix.
  describe('chunk import prefix invalidation', () => {
    const prefixedBuild = async (mem: ReturnType<typeof createMemoryIo>, importPrefix: string) => {
      const adapter = createFakeBuildAdapter({ io: mem });
      await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        fooWith(),
        { ...makeConfig(), chunkNames: { ...DEFAULT_CHUNK_NAMES, importPrefix } },
        makeFedOptions(),
        [],
        BUILD_OPTIONS
      );
      return adapter;
    };

    it('re-uses the cached shared bundle when the prefix is unchanged', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await prefixedBuild(mem, '@acme-chunks');
      const adapter = await prefixedBuild(mem, '@acme-chunks');

      expect(adapter.calls.setup).toHaveLength(0);
    });

    it('rebuilds when the prefix changed under an unchanged config', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await prefixedBuild(mem, '@nf-internal');
      const adapter = await prefixedBuild(mem, '@acme-chunks');

      expect(adapter.calls.setup).toHaveLength(1);
    });

    // Keyed by name and only when not the default, so default keys stay as they were and a name
    // added later moves no key that sets only the prefix.
    it('keys a custom prefix, and the default not at all', () => {
      const key = (chunkNames: ChunkNames) =>
        getChecksumCore(createMemoryIo(), fooWith(), chunkNames, '0', '', {}, {}, {});

      expect(key({ importPrefix: '@nf-internal', filePrefix: 'chunk-' })).toBe(
        key(DEFAULT_CHUNK_NAMES)
      );
      expect(key({ importPrefix: '@acme-chunks', filePrefix: 'chunk-' })).not.toBe(
        key(DEFAULT_CHUNK_NAMES)
      );
      expect(key({ importPrefix: '@acme-chunks', filePrefix: 'chunk-' })).not.toBe(
        key({ importPrefix: '@acme', filePrefix: 'chunk-' })
      );
    });

    // A cached bundle holds its chunks under their file names, so a new file prefix must miss.
    it('keys each file prefix apart, the default not at all', () => {
      const key = (chunkNames: Partial<ChunkNames>) =>
        getChecksumCore(
          createMemoryIo(),
          fooWith(),
          { ...DEFAULT_CHUNK_NAMES, ...chunkNames },
          '0',
          '',
          {},
          {},
          {}
        );

      const keys = [
        key({}),
        key({ filePrefix: 'c.' }),
        key({ filePrefix: '' }),
        key({ importPrefix: '@acme-chunks' }),
        key({ importPrefix: '@acme-chunks', filePrefix: 'c.' }),
      ];
      expect(new Set(keys).size).toBe(keys.length);
      expect(key({ filePrefix: 'chunk-' })).toBe(key({}));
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
          fooWith(),
          makeConfig(),
          makeFedOptions(),
          [],
          BUILD_OPTIONS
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
          fooWith(),
          makeConfig(),
          makeFedOptions(),
          [],
          BUILD_OPTIONS
        )
      ).rejects.toThrow('setup failed');
      expect(fake.calls.dispose).toEqual([]);
    });
  });

  // A linked lib rebuilds under a fixed version, so the installed version cannot invalidate
  // it — the content signal is the only thing standing between an edit and a stale bundle.
  // Independent of whether the adapter watches linked deps: that only decides whether the
  // edit is noticed live, never whether the next build is correct.
  describe('linked-content invalidation', () => {
    const linkedAt = (dir: string): PackageJsonRepository => ({
      getPackageJsonFiles: () => [{ content: {}, directory: '/ws' }],
      findDepPackageJson: () => `${dir}/package.json`,
      readJson: () => ({ version: '2.0.0', type: 'module', module: './index.mjs' }),
      exists: () => false,
    });

    const build = async (mem: ReturnType<typeof createMemoryIo>, dir: string) => {
      const adapter = createFakeBuildAdapter({ io: mem });
      const result = await bundleSharedCore(
        { io: mem, repo: linkedAt(dir), adapter },
        fooWith(),
        makeConfig(),
        makeFedOptions(),
        [],
        BUILD_OPTIONS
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

    // The mirror of the above, in the shape that regressed: under pnpm's default linker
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

  // core#233: a configured packageInfo used to count as vendored when it had no version, which kept
  // the installed version out of the key and the record. For a sub-path of an installed package
  // (Angular's locales) that served a stale bundle after an upgrade, and the record carried the
  // range's floor next to its root's installed version: two versions of one package in one remote,
  // which the orchestrator answers by loading that remote's own copy of the whole package.
  describe('record version of a configured packageInfo (core#233)', () => {
    afterEach(() => vi.restoreAllMocks());

    const configured = (packageInfo: { version?: string }, extra = {}) =>
      fooWith({
        version: '2.0.0',
        packageInfo: { entryPoint: 'foo/locale.js', esm: true, ...packageInfo } as NonNullable<
          NormalizedDependencyConfig['packageInfo']
        >,
        ...extra,
      });

    const notInstalled: PackageJsonRepository = {
      ...repoAtVersion(''),
      findDepPackageJson: () => null,
    };

    const buildWith = (
      mem: ReturnType<typeof createMemoryIo>,
      repo: PackageJsonRepository,
      sharedBundles: Record<string, NormalizedDependencyConfig>
    ) =>
      bundleSharedCore(
        { io: mem, repo, adapter: createFakeBuildAdapter({ io: mem }) },
        sharedBundles,
        makeConfig(),
        makeFedOptions(),
        [],
        BUILD_OPTIONS
      );

    // The shape the Angular adapter produces: share() with a literal range and a packageInfo
    // without a version, so share() sets no version of its own.
    it('records the installed version for a packageInfo without one, on a build and on a hit', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}').setFile('/ws/package.json', '{}');
      const shared = shareCore(
        mem,
        {
          foo: {
            requiredVersion: '^2.0.0',
            includeSecondaries: false,
            packageInfo: { entryPoint: 'foo/locale.js', esm: true },
          },
        },
        '/ws',
        DEFAULT_SKIP_LIST,
        repoAtVersion('2.3.4')
      )['foo']!;
      const viaShare = fooWith({
        packageInfo: shared.packageInfo as NonNullable<NormalizedDependencyConfig['packageInfo']>,
      });

      const fresh = await cachedBuild(mem, '2.3.4', viaShare);
      const hit = await cachedBuild(mem, '2.3.4', viaShare);

      expect(fresh.result.shared[0]).toMatchObject({ packageName: 'foo', version: '2.3.4' });
      expect(hit.adapter.calls.setup).toHaveLength(0);
      expect(hit.result.shared).toEqual(fresh.result.shared);
    });

    it('rebuilds when the installed version moves', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.3.4', configured({}));
      const { adapter, result } = await cachedBuild(mem, '2.3.5', configured({}));

      expect(adapter.calls.setup).toHaveLength(1);
      expect(result.shared[0]).toMatchObject({ version: '2.3.5' });
    });

    // A production build renames entries after their content; a dev build keeps the version-based
    // name, which used to hash the literal 'undefined' and so never moved with the installed bytes.
    it('gives a dev entry a new file name when the installed version moves', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const devBuild = (version: string) =>
        bundleSharedCore(
          { io: mem, repo: repoAtVersion(version), adapter: createFakeBuildAdapter({ io: mem }) },
          configured({}),
          makeConfig(),
          makeFedOptions({ dev: true }),
          [],
          BUILD_OPTIONS
        );

      const before = await devBuild('2.3.4');
      const after = await devBuild('2.3.5');

      expect(after.shared[0]!.outFileName).not.toBe(before.shared[0]!.outFileName);
    });

    it('keeps a pinned packageInfo.version and ignores the installed one', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.3.4', configured({ version: '1.9.0' }));
      const { adapter, result } = await cachedBuild(mem, '2.3.5', configured({ version: '1.9.0' }));

      expect(adapter.calls.setup).toHaveLength(0);
      expect(result.shared[0]).toMatchObject({ version: '1.9.0' });
    });

    it('falls back to the declared version and warns when the package is not installed', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await buildWith(mem, notInstalled, configured({}));

      expect(result.shared[0]).toMatchObject({ version: '2.0.0' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('records 2.0.0'));
    });

    it('warns about a record without any version', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await buildWith(mem, notInstalled, configured({}, { version: undefined }));

      expect(result.shared[0]!.version).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('records no version'));
    });
  });

  describe('bundler chunks', () => {
    afterEach(() => vi.restoreAllMocks());

    // The chunks a bundle wrote, by the content-derived name core gave them.
    const chunksOf = (result: SharedBundleResult) =>
      result.outputFiles.map(f => f.fileName).filter(f => /^chunk-[^.]+\.js$/.test(f));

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
        importPrefix?: string;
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
      config.chunkNames = {
        ...DEFAULT_CHUNK_NAMES,
        importPrefix: opts.importPrefix ?? '@nf-internal',
      };
      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        fooWith(),
        config,
        makeFedOptions(),
        [],
        { ...BUILD_OPTIONS, chunks: opts.chunks ?? true, platform: opts.platform ?? 'browser' }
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

      const entry = mem.readText(path.join('/ws/dist', result.shared[0]!.outFileName));
      expect(entry).toContain(toChunkImport(chunk!));
      expect(entry).not.toContain('AAAAAAAA');
    });

    it('rewrites chunk imports under the configured import prefix', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', {
        importPrefix: '@acme-chunks',
      });

      const [chunk] = chunksOf(result);
      const entry = mem.readText(path.join('/ws/dist', result.shared[0]!.outFileName));
      expect(entry).toContain(toChunkImport(chunk!, '@acme-chunks'));
      expect(entry).not.toContain('@nf-internal');
    });

    it('follows a backtick chunk import and leaves a relative CSS import as written', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', {
        entryText: "import'./foo.css';export const l=()=>import(`./chunk-AAAAAAAA.js`);\n",
      });

      const [chunk] = chunksOf(result);
      const entry = mem.readText(path.join('/ws/dist', result.shared[0]!.outFileName));
      expect(entry).toContain(`import(\`${toChunkImport(chunk!)}\`)`);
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
      expect(result.shared.some(e => e.packageName.startsWith('@nf-internal/'))).toBe(false);
    });

    // A worker is loaded by URL, not imported: the adapter reports it as an asset, and core never
    // renames or rewrites an asset, a script included.
    it('neither renames nor rewrites a script reported as an asset', async () => {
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
        fooWith(),
        makeConfig(),
        makeFedOptions(),
        [],
        { ...BUILD_OPTIONS, chunks: true }
      );

      const files = result.outputFiles.map(f => f.fileName);
      expect(files).toContain('chunk-WORKER01.js');
      expect(mem.readText('/ws/dist/chunk-WORKER01.js')).toBe(workerText);
      const entry = mem.readText(path.join('/ws/dist', result.shared[0]!.outFileName));
      expect(entry).toContain("new URL('./chunk-WORKER01.js'");
    });

    // The entry's import is rewritten to `@nf-internal/*` whatever `chunks` says; the owner map of
    // the record lists it once remoteEntry.json is assembled.
    it('rewrites the import of a chunk a bundle told not to split emits', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', { chunks: false });

      const [chunk] = chunksOf(result);
      expect(result.shared[0]).not.toHaveProperty('bundle');
      const entry = mem.readText(path.join('/ws/dist', result.shared[0]!.outFileName));
      expect(entry).toContain(toChunkImport(chunk!));
    });

    // A bundler may import one entry from another. Only reported chunks become @nf-internal/*: an
    // entry is published under its own name, so it is never a chunk.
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

      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        { ...fooWith(), bar: fooWith().foo! },
        config,
        makeFedOptions({ dev: true }),
        [],
        { ...BUILD_OPTIONS, chunks: true }
      );

      const [a, b] = result.shared.map(e => e.outFileName);
      expect(result.shared.map(e => e.packageName)).toEqual(['foo', 'bar']);
      expect(chunksOf(result)).toEqual([]);
      expect(mem.readText(path.join('/ws/dist', a!))).toBe(`export * from './${b}';\n`);
    });

    // A production entry is renamed after its bytes, so an entry that imports it, or a cycle of
    // two, must follow the new name: the bundler wrote the old one (4.x left it dangling).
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
        { ...fooWith(), bar: fooWith().foo! },
        makeConfig(),
        makeFedOptions({ dev: false }),
        [],
        { ...BUILD_OPTIONS, chunks: true }
      );

      const [a, b] = result.shared.map(e => e.outFileName);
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
        [result.shared[0]!.outFileName, chunk!, `${chunk}.map`].sort()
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
          fooWith(),
          makeConfig(),
          makeFedOptions(),
          [],
          { ...BUILD_OPTIONS, chunks: true }
        )
      ).rejects.toThrow("NFBuildAdapter.build returned a relative fileName 'foo.js'");
    });

    // Core reads every file from the bundle's folder by base name, renames and copies it: a file
    // never written, or written into a subfolder, used to end in a bare ENOENT.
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
          fooWith(),
          makeConfig(),
          makeFedOptions(),
          [],
          { ...BUILD_OPTIONS, chunks: true }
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
          fooWith(),
          makeConfig(),
          makeFedOptions(),
          [],
          BUILD_OPTIONS
        )
      ).rejects.toThrow(/foo\.css', missing from outdir/);
    });

    // An adapter that names entries itself: taken for a chunk, the entry was renamed by content and
    // published as a chunk, while remoteEntry.json and the cache pointed at a file never written.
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
          fooWith(),
          makeConfig(),
          makeFedOptions(),
          [],
          { ...BUILD_OPTIONS, chunks: true }
        )
      ).rejects.toThrow(/reported no output with kind 'entry' and entry 'foo\..*\.js'/);
      expect(mem.exists('/cache/shared.meta.json')).toBe(false);
      expect(notice).not.toHaveBeenCalled();
    });

    // An adapter that names entries itself says which file is which entry through `entry`.
    it.each([true, false])(
      'publishes an entry the adapter named itself and marked with entry (dev: %s)',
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
          fooWith(),
          makeConfig(),
          makeFedOptions({ dev }),
          [],
          { ...BUILD_OPTIONS, chunks: true }
        );

        expect(result.shared).toHaveLength(1);
        const { outFileName } = result.shared[0]!;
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
      expect(result.shared.map(e => e.outFileName)).not.toContain('foo.css');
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
        fooWith(),
        makeConfig(),
        makeFedOptions(),
        [],
        BUILD_OPTIONS
      );
    };

    // core#153: the map used to keep its version-based name while the entry was re-hashed.
    it('renames the map with the entry and points the comment at it', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await mappedBuild(mem);

      const outFileName = result.shared[0]!.outFileName;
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

      const outFileName = result.shared[0]!.outFileName;
      const persisted: { files: string[] } = JSON.parse(
        mem.readText(path.join('/cache', 'shared.meta.json'))
      );
      expect(persisted.files).toEqual(expect.arrayContaining([outFileName, `${outFileName}.map`]));
      expect(persisted.files.filter(f => f.endsWith('.map'))).toHaveLength(1);
      for (const file of persisted.files) {
        expect(mem.isFile(path.join('/ws/dist', file))).toBe(true);
      }
    });

    // The comment is left out of the hash, so emitting a map does not change the entry's name,
    // and entries built without maps keep the names they had before core#153.
    it('names the entry the same with or without a sourcemap', async () => {
      const mapped = await mappedBuild(createMemoryIo().setFile(ROOT_PKG, '{}'));
      const plain = await mappedBuild(createMemoryIo().setFile(ROOT_PKG, '{}'), {
        comment: false,
        map: false,
      });

      expect(mapped.shared[0]!.outFileName).toBe(plain.shared[0]!.outFileName);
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

    const pkg = (name: string): Record<string, NormalizedDependencyConfig> => ({
      [name]: {
        singleton: true,
        strictVersion: false,
        requiredVersion: '^1.0.0',
        version: '1.0.0',
        chunks: true,
        platform: 'browser',
        build: 'separate',
        packageInfo: { entryPoint: `/n/${name}/index.js`, version: '1.0.0', esm: true },
      },
    });

    const bundle = (name: string) =>
      bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter: sharingAdapter() },
        pkg(name),
        makeConfig(),
        makeFedOptions(),
        [],
        { platform: 'browser', bundleName: `browser-${name}`, chunks: true }
      );

    const [a, b] = await Promise.all([bundle('a'), bundle('b')]);

    const chunkOf = (result: typeof a) =>
      result.outputFiles.map(f => f.fileName).find(f => f !== result.shared[0]!.outFileName)!;
    expect(chunkOf(a)).toBe(chunkOf(b));
    expect(mem.isFile(path.join('/cache', 'browser-a', chunkOf(a)))).toBe(true);
    expect(mem.isFile(path.join('/cache', 'browser-b', chunkOf(b)))).toBe(true);
    expect(mem.isFile(path.join('/ws/dist', chunkOf(a)))).toBe(true);
  });
});

// core#195: a secondary published only because of keepAll may import an uninstalled optional
// peer; the bundle fails, and the notice should name that cause next to the Node.js one.
describe('bundleSharedCore error notice', () => {
  function entry(entryPoint: string, includeSecondaries?: boolean): NormalizedDependencyConfig {
    return {
      singleton: true,
      strictVersion: false,
      requiredVersion: '^1.0.0',
      chunks: false,
      platform: 'browser',
      build: 'default',
      ...(includeSecondaries !== undefined && { includeSecondaries }),
      packageInfo: { entryPoint, version: '1.0.0', esm: true },
    };
  }

  async function failingBuild(
    sharedBundles: Record<string, NormalizedDependencyConfig>,
    ignoreUnusedDeps: boolean
  ): Promise<string> {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter: NFBuildAdapter = {
      ...createFakeBuildAdapter({ io: mem }),
      build: async () => {
        throw new Error('Could not resolve "@pkg/peer"');
      },
    };
    const config = makeConfig();
    config.features.ignoreUnusedDeps = ignoreUnusedDeps;
    const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await expect(
      bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter },
        sharedBundles,
        config,
        makeFedOptions(),
        [],
        BUILD_OPTIONS
      )
    ).rejects.toThrow('Could not resolve');

    const output = notice.mock.calls.map(c => c.join(' ')).join('\n');
    vi.restoreAllMocks();
    return output;
  }

  it('names the packages whose secondaries keepAll published', async () => {
    const output = await failingBuild(
      {
        '@pkg/browser': entry('@pkg/browser/index.js', true),
        '@pkg/browser/animations': entry('@pkg/browser/animations.js', true),
        rxjs: entry('rxjs/index.js'),
      },
      true
    );

    expect(output).toContain("All entry points of '@pkg/browser' are published");
    expect(output).toContain('optional peer');
    expect(output).not.toContain("'rxjs'");
    expect(output).toContain('Node.js package');
  });

  // Nothing prunes secondaries then, so they are published the same way keepAll publishes them.
  it('names every package with secondaries when ignoreUnusedDeps is off', async () => {
    const output = await failingBuild(
      {
        '@pkg/browser': entry('@pkg/browser/index.js'),
        '@pkg/browser/animations': entry('@pkg/browser/animations.js'),
      },
      false
    );

    expect(output).toContain("All entry points of '@pkg/browser' are published");
  });

  it('shows only the Node.js notice when no secondary is kept wholesale', async () => {
    const output = await failingBuild(
      {
        '@pkg/browser': entry('@pkg/browser/index.js', true),
        rxjs: entry('rxjs/index.js'),
        'rxjs/operators': entry('rxjs/operators/index.js'),
      },
      true
    );

    expect(output).toContain('Node.js package');
    expect(output).not.toContain('All entry points');
  });
});
