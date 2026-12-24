import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { bundleSharedCore } from './bundle-shared.js';
import { parseBuilderVersion, readBuilderPackageJson } from '../cache/cache-persistence.js';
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
import type {
  ExternalsCacheKey,
  NFBuildAdapter,
} from '../../domain/core/build-adapter.contract.js';
import type { NormalizedExternalConfig } from '../../domain/config/external-config.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';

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
    $type: 'classic',
    name: 'app',
    exposes: {},
    shared: {},
    sharedMappings: {},
    sharedMappingsConfig: {},
    skip: prepareSkipList([]),
    chunks: false,
    externals: [],
    features: {
      mappingVersion: false,
      ignoreUnusedDeps: false,
      denseChunking: false,
      denseExternals: false,
      integrityHashes: false,
      synthesizeCjsExports: true,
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
    federationCache: { externals: [], bundlerCache: undefined, cachePath: '/cache' },
    entryPoints: [],
    projectName: 'app',
    cacheExternalArtifacts: false,
    watchLinkedDeps: false,
    ...overrides,
  };
}

describe('bundleSharedCore (via injected io, repo and build adapter)', () => {
  it('bundles a package whose packageInfo is already configured', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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

    expect(result.externals).toHaveLength(1);
    expect(result.externals[0]).toMatchObject({
      packageName: 'foo',
      version: '1.0.0',
      singleton: true,
      requiredVersion: '^1.0.0',
    });
    expect(result.externals[0]!.outFileName).toMatch(/^foo\..{10}\.js$/);
    expect(adapter.calls.setup).toHaveLength(1);
    expect(adapter.calls.setup[0]!.options.kind).toBe('shared');
    expect(adapter.calls.dispose).toHaveLength(1);
    // metadata persisted through the injected io
    expect(mem.exists(path.join('/cache', 'shared.meta.json'))).toBe(true);
  });

  // core#156: path.join nested an absolute outputPath under workspaceRoot (/ws/out/dist).
  it('copies to an absolute outputPath on both the fresh and the cached path', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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
    const fedOptions = makeFedOptions({ outputPath: '/out/dist', cacheExternalArtifacts: true });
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
    const outFile = path.join('/out/dist', fresh.externals[0]!.outFileName);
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
    const fooBundle: Record<string, NormalizedExternalConfig> = {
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
        makeFedOptions({ cacheExternalArtifacts: true }),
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

  // A cached bundle is built against one external list; serving it against another either leaves a
  // bare import nothing resolves or keeps a private copy of what is now shared.
  describe('cache entries built against other externals', () => {
    const SEPARATE = { ...BUILD_OPTIONS, bundleName: 'browser-foo' };
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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
      const fedOptions = makeFedOptions({ cacheExternalArtifacts: true });
      const run = (planExternals: string[], userExternals: string[] = [], body = 'export {};') => {
        const adapter = createFakeBuildAdapter({ io: mem, contents: () => body });
        return bundleSharedCore(
          { io: mem, repo, adapter },
          sharedBundles,
          { ...makeConfig(), externals: userExternals },
          fedOptions,
          planExternals,
          SEPARATE
        ).then(() => adapter.calls.setup.length);
      };
      return { mem, run };
    };

    it('misses once a specifier the bundle imports is no longer external (pruned)', async () => {
      const { run } = setup();
      const importsBar = "import 'bar';\nexport {};";
      expect(await run(['bar'], [], importsBar)).toBe(1);
      expect(await run(['bar'], [], importsBar)).toBe(0);
      expect(await run([], [], importsBar)).toBe(1);
    });

    it('keeps the entry when a removed external was never imported', async () => {
      const { run } = setup();
      expect(await run(['bar'])).toBe(1);
      expect(await run([])).toBe(0);
    });

    it('misses once a package the entries depend on becomes external', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run(['bar/testing'])).toBe(1);
    });

    it('keeps the entry when an unrelated package becomes external', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run(['baz'])).toBe(0);
    });

    it('misses once config.externals gains an entry the adapter receives', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run(['host-sdk'], ['host-sdk'])).toBe(1);
    });

    // planSeparate strips foo's own subpaths from the externals it passes, so the bytes are the same.
    it('keeps the entry when config.externals gains an entry this plan does not pass', async () => {
      const { run } = setup();
      expect(await run([])).toBe(1);
      expect(await run([], ['foo/internal'])).toBe(0);
    });

    it('misses on metadata written before the external list was recorded', async () => {
      const { mem, run } = setup();
      expect(await run([])).toBe(1);
      const metaFile = path.join('/cache', 'browser-foo.meta.json');
      const {
        builtExternals: _b,
        externalImports: _i,
        ...legacy
      } = JSON.parse(mem.readText(metaFile));
      mem.writeText(metaFile, JSON.stringify(legacy));
      expect(await run([])).toBe(1);
      expect(await run([])).toBe(0);
    });
  });

  // The bundle inlines what is not shared, so a cached one holds the dependency versions it was
  // built from, whatever its own packages' versions say.
  describe('cache entries built from other installed dependencies', () => {
    const LIB: NormalizedExternalConfig = {
      singleton: true,
      strictVersion: false,
      requiredVersion: '^1.0.0',
      version: '1.0.0',
      chunks: false,
      platform: 'browser',
      build: 'package',
    };

    const setup = () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}').setFile('/ws/package.json', '{}');
      const install = (dir: string, version: string, fields: object = {}) => {
        const name = dir.slice(dir.lastIndexOf('node_modules/') + 'node_modules/'.length);
        mem.setFile(
          `/ws/${dir}/package.json`,
          JSON.stringify({ name, version, module: 'index.js', ...fields })
        );
        mem.setFile(`/ws/${dir}/index.js`, 'export {};');
      };
      const repo = createPackageJsonRepository(mem);
      const run = async (external: string[] = []) => {
        const adapter = createFakeBuildAdapter({ io: mem });
        await bundleSharedCore(
          { io: mem, repo, adapter },
          { lib: LIB },
          makeConfig(),
          makeFedOptions({ cacheExternalArtifacts: true }),
          external,
          { ...BUILD_OPTIONS, bundleName: 'browser-lib' }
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

    // lib imports zed without declaring it, so it may hold a copy though only mid, an
    // external, declares it.
    it('misses once a package only an external declares is external too', async () => {
      const { install, run } = setup();
      install('node_modules/lib', '1.0.0', { dependencies: { mid: '1' } });
      install('node_modules/mid', '1.0.0', { dependencies: { zed: '1' } });
      install('node_modules/zed', '1.0.0');
      expect([await run(['mid']), await run(['mid'])]).toEqual(['built', 'hit']);
      expect(await run(['mid', 'zed'])).toBe('built');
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
          [expect.stringMatching(/^Cached browser-lib externals are damaged/)],
        ]);
        expect(await run()).toBe('hit');
      });
    });
  });

  it('carries a configured pool through to the shared external', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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

    expect(result.externals[0]).toMatchObject({
      packageName: 'foo',
      pool: 'critical',
    });
  });

  it('carries preload through to the shared external', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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

    expect(result.externals[0]).toMatchObject({ packageName: 'foo', preload: true });
  });

  it('omits pool from the shared external when it is not configured', async () => {
    const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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

    expect(result.externals[0]).not.toHaveProperty('pool');
    expect(result.externals[0]).not.toHaveProperty('preload');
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

    const external = adapter.calls.setup[0]!.options.external;
    expect(external).toContain('rxjs');
    for (const builtIn of ['fs', 'node:fs', 'path', 'node:path']) {
      expect(external.includes(builtIn)).toBe(builtIns);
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
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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

    expect(result.externals).toHaveLength(1);
    expect(result.externals[0]).toMatchObject({ packageName: 'foo', version: '2.0.0' });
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
      const sharedBundles: Record<string, NormalizedExternalConfig> = {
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
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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
        async setup(_name, opts) {
          outdir = opts.outdir;
          outName = opts.entryPoints[0]!.outName;
        },
        async build() {
          io.writeText(path.join(outdir, outName), body);
          return [{ fileName: path.join(outdir, outName) }];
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
      return result.externals[0]!.outFileName;
    };

    const a = await build('export const x = 1;\n');
    const b = await build('export const x = 2;\n');

    expect(a).toMatch(/^foo\..{10}\.js$/);
    expect(a).toBe(await build('export const x = 1;\n')); // stable for identical content
    expect(a).not.toBe(b); // changes when content changes
  });

  it('routes a CommonJS external through a synthetic named-exports entry', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/n/dayjs/dayjs.min.js', '!function(t,e){module.exports=e()}(this,function(){})');
    const adapter = createFakeBuildAdapter({ io: mem });
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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
    expect(synthetic).toContain('import _nfDefault from "/n/dayjs/dayjs.min.js";');
    expect(synthetic).toContain('as isDayjs');
  });

  it('leaves a CommonJS external untouched when synthesizeCjsExports is disabled', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/n/dayjs/dayjs.min.js', '!function(t,e){module.exports=e()}(this,function(){})');
    const adapter = createFakeBuildAdapter({ io: mem });
    const evaluate = vi.fn(() => ({ isDayjs: () => {} }));
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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
    const config = makeConfig();
    config.features.synthesizeCjsExports = false;

    await bundleSharedCore(
      { io: mem, repo: emptyRepo, adapter, evaluateModule: evaluate },
      sharedBundles,
      config,
      makeFedOptions(),
      [],
      BUILD_OPTIONS
    );

    expect(evaluate).not.toHaveBeenCalled();
    expect(adapter.calls.setup[0]!.options.entryPoints[0]!.fileName).toBe('/n/dayjs/dayjs.min.js');
  });

  it('leaves an ESM external on its original entry and never evaluates it', async () => {
    const mem = createMemoryIo()
      .setFile(ROOT_PKG, '{}')
      .setFile('/n/rxjs/dist/esm/index.js', `export { Observable } from './internal/Observable';`);
    const adapter = createFakeBuildAdapter({ io: mem });
    const evaluate = vi.fn(() => ({}));
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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

  it('reuses the bundle cache when denseExternals is toggled (same output name)', async () => {
    const sharedBundles: Record<string, NormalizedExternalConfig> = {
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

    const buildWith = async (denseExternals: boolean) => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const config = makeConfig();
      config.features.denseExternals = denseExternals;
      const result = await bundleSharedCore(
        { io: mem, repo: emptyRepo, adapter: createFakeBuildAdapter({ io: mem }) },
        sharedBundles,
        config,
        makeFedOptions(),
        [],
        BUILD_OPTIONS
      );
      return result.externals[0]!.outFileName;
    };

    // denseExternals must not participate in the bundler cache key: identical output name.
    expect(await buildWith(false)).toBe(await buildWith(true));
  });

  const fooWith = (
    extra: Partial<NormalizedExternalConfig> = {}
  ): Record<string, NormalizedExternalConfig> => ({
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
    sharedBundles: Record<string, NormalizedExternalConfig> = fooWith(),
    externalsCacheKey?: ExternalsCacheKey,
    buildOptions = BUILD_OPTIONS
  ) => {
    const adapter = { ...createFakeBuildAdapter({ io: mem }), externalsCacheKey };
    const result = await bundleSharedCore(
      { io: mem, repo: repoAtVersion(version), adapter },
      sharedBundles,
      makeConfig(),
      makeFedOptions({ cacheExternalArtifacts: true }),
      [],
      buildOptions
    );
    return { adapter, result };
  };

  // All three config styles must invalidate on an installed-version bump. `shareAll` and
  // `requiredVersion: 'auto'` leave `version` unset; an explicit range pins it to something that
  // stays constant across the bump — which is exactly how the stale bundle used to survive.
  const CONFIG_STYLES: Array<[string, Record<string, NormalizedExternalConfig>]> = [
    ['shareAll (no declared version)', fooWith()],
    ["share + requiredVersion 'auto'", fooWith({ requiredVersion: 'auto' })],
    ['share + explicit declared range', fooWith({ version: '^2.0.0' })],
  ];

  describe.each(CONFIG_STYLES)('installed-version invalidation — %s', (_label, sharedBundles) => {
    it('re-uses the cached externals when the installed version is unchanged', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', sharedBundles);
      const { adapter, result } = await cachedBuild(mem, '2.0.0', sharedBundles);

      expect(adapter.calls.setup).toHaveLength(0);
      expect(result.externals[0]).toMatchObject({ packageName: 'foo', version: '2.0.0' });
    });

    it('rebuilds when the installed version changed under an unchanged config', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.0.0', sharedBundles);
      const { adapter, result } = await cachedBuild(mem, '2.0.1', sharedBundles);

      expect(adapter.calls.setup).toHaveLength(1);
      expect(result.externals[0]).toMatchObject({ packageName: 'foo', version: '2.0.1' });
    });
  });

  describe('adapter cache key invalidation', () => {
    const key = (sourcemap: boolean): ExternalsCacheKey => ({
      adapter: 'fake@1.0.0',
      options: { sourcemap },
    });

    it('re-uses the cached externals when the adapter key is unchanged', async () => {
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
  // Independent of watchLinkedDeps: that option only decides whether the edit is noticed
  // live, never whether the next build is correct.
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
        makeFedOptions({ cacheExternalArtifacts: true }),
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

    it('re-uses the cached externals when the linked source is untouched', async () => {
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
          NormalizedExternalConfig['packageInfo']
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
      sharedBundles: Record<string, NormalizedExternalConfig>
    ) =>
      bundleSharedCore(
        { io: mem, repo, adapter: createFakeBuildAdapter({ io: mem }) },
        sharedBundles,
        makeConfig(),
        makeFedOptions({ cacheExternalArtifacts: true }),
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
        packageInfo: shared.packageInfo as NonNullable<NormalizedExternalConfig['packageInfo']>,
      });

      const fresh = await cachedBuild(mem, '2.3.4', viaShare);
      const hit = await cachedBuild(mem, '2.3.4', viaShare);

      expect(fresh.result.externals[0]).toMatchObject({ packageName: 'foo', version: '2.3.4' });
      expect(hit.adapter.calls.setup).toHaveLength(0);
      expect(hit.result.externals).toEqual(fresh.result.externals);
    });

    it('rebuilds when the installed version moves', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.3.4', configured({}));
      const { adapter, result } = await cachedBuild(mem, '2.3.5', configured({}));

      expect(adapter.calls.setup).toHaveLength(1);
      expect(result.externals[0]).toMatchObject({ version: '2.3.5' });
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

      expect(after.externals[0]!.outFileName).not.toBe(before.externals[0]!.outFileName);
    });

    it('keeps a pinned packageInfo.version and ignores the installed one', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      await cachedBuild(mem, '2.3.4', configured({ version: '1.9.0' }));
      const { adapter, result } = await cachedBuild(mem, '2.3.5', configured({ version: '1.9.0' }));

      expect(adapter.calls.setup).toHaveLength(0);
      expect(result.externals[0]).toMatchObject({ version: '1.9.0' });
    });

    it('falls back to the declared version and warns when the package is not installed', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await buildWith(mem, notInstalled, configured({}));

      expect(result.externals[0]).toMatchObject({ version: '2.0.0' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('records 2.0.0'));
    });

    it('warns about a record without any version', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await buildWith(mem, notInstalled, configured({}, { version: undefined }));

      expect(result.externals[0]!.version).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('records no version'));
    });
  });

  describe('bundler chunks', () => {
    afterEach(() => vi.restoreAllMocks());

    // The adapter emits the entry plus a chunk it imports; the entry keeps its pre-hash name so
    // the chunk rename shows up in the text the entry hash is then taken from.
    const chunkedBuild = async (
      mem: ReturnType<typeof createMemoryIo>,
      chunkText: string,
      denseChunking: boolean,
      opts: {
        integrityHashes?: boolean;
        cache?: boolean;
        platform?: 'browser' | 'node';
        asset?: boolean;
        entryText?: string;
        dev?: boolean;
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
      config.features.denseChunking = denseChunking;
      config.features.integrityHashes = !!opts.integrityHashes;
      const result = await bundleSharedCore(
        { io: mem, repo: repoAtVersion('2.0.0'), adapter },
        fooWith(),
        config,
        makeFedOptions({ cacheExternalArtifacts: !!opts.cache, dev: !!opts.dev }),
        [],
        { ...BUILD_OPTIONS, chunks: true, platform: opts.platform ?? 'browser' }
      );
      return Object.assign(result, { adapter });
    };

    it('publishes a chunk under a name derived from its content, scoped to this remote', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', false);

      const chunk = result.externals.find(e => e.packageName.startsWith('@nf-internal/'))!;
      expect(chunk).toMatchObject({ singleton: false, strictVersion: false, version: '0.0.0' });
      expect(chunk.outFileName).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
      expect(chunk.outFileName).not.toBe('chunk-AAAAAAAA.js');
      expect(chunk.packageName).toBe(`@nf-internal/${chunk.outFileName.replace(/\.js$/, '')}`);
      expect(mem.isFile(path.join('/ws/dist', chunk.outFileName))).toBe(true);
      expect(mem.isFile(path.join('/ws/dist', `${chunk.outFileName}.map`))).toBe(true);
      expect(mem.isFile('/ws/dist/chunk-AAAAAAAA.js')).toBe(false);

      const entry = mem.readText(path.join('/ws/dist', result.externals[0]!.outFileName));
      expect(entry).toContain(chunk.packageName);
      expect(entry).not.toContain('AAAAAAAA');
    });

    // Dev keeps the entry's name, but its chunks are renamed all the same.
    it('points a dev entry at the published chunk', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', false, { dev: true });

      const chunk = result.externals.find(e => e.packageName.startsWith('@nf-internal/'))!;
      const entry = mem.readText(path.join('/ws/dist', result.externals[0]!.outFileName));
      expect(chunk.outFileName).not.toBe('chunk-AAAAAAAA.js');
      expect(entry).toBe(`export * from '${chunk.packageName}';\n`);
    });

    it('follows a backtick chunk import and leaves a relative CSS import as written', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', false, {
        entryText: "import'./foo.css';export const l=()=>import(`./chunk-AAAAAAAA.js`);\n",
      });

      const chunk = result.externals.find(e => e.packageName.startsWith('@nf-internal/'))!;
      const entry = mem.readText(path.join('/ws/dist', result.externals[0]!.outFileName));
      expect(entry).toContain(`import(\`${chunk.packageName}\`)`);
      expect(entry).toContain("import'./foo.css'");
      expect(entry).not.toContain('AAAAAAAA');
    });

    it('lists the content-derived name under the bundle when chunks are dense', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', true);

      const [chunk] = result.chunks!['shared']!;
      expect(chunk).toMatch(/^chunk-[A-Z2-7]{8}\.js$/);
      expect(chunk).not.toBe('chunk-AAAAAAAA.js');
      expect(mem.isFile(path.join('/ws/dist', chunk!))).toBe(true);
      expect(result.externals.some(e => e.packageName.startsWith('@nf-internal/'))).toBe(false);
    });

    // A bundler may import one entry from another. Only reported chunks become @nf-internal/*: an
    // entry is published under its own name, so it is never a chunk.
    describe('an entry that imports another entry', () => {
      const build = async ({ denseChunking = false, dev = false, imported = 'b' } = {}) => {
        const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
        const adapter: FakeBuildAdapter = createFakeBuildAdapter({
          results: name => {
            const { options } = [...adapter.calls.setup].reverse().find(s => s.name === name)!;
            const [a, b] = options.entryPoints.map(ep => path.join(options.outdir, ep.outName));
            mem.setFile(a!, `export * from './${path.basename(b!)}';\n`);
            mem.setFile(b!, `export const ${imported} = 1;\n`);
            return [{ fileName: a! }, { fileName: b! }];
          },
        });
        const config = makeConfig();
        config.features.denseChunking = denseChunking;

        const result = await bundleSharedCore(
          { io: mem, repo: repoAtVersion('2.0.0'), adapter },
          { ...fooWith(), bar: fooWith().foo! },
          config,
          makeFedOptions({ dev }),
          [],
          { ...BUILD_OPTIONS, chunks: true }
        );

        return { mem, result };
      };

      // Production renames every entry, so the import has to follow (dev keeps the names).
      it.each([
        { dev: true, denseChunking: false },
        { dev: true, denseChunking: true },
        { dev: false, denseChunking: false },
        { dev: false, denseChunking: true },
      ])('stays relative, unlisted and points at the published file (%o)', async options => {
        const { mem, result } = await build(options);

        const [a, b] = result.externals.map(e => e.outFileName);
        expect(result.externals.map(e => e.packageName)).toEqual(['foo', 'bar']);
        expect(result.chunks).toBeUndefined();
        expect(mem.readText(path.join('/ws/dist', a!))).toBe(`export * from './${b}';\n`);
      });

      // Under its old name, a cached importer would keep asking for the file that is gone.
      it('gets a new name when the entry it imports changes', async () => {
        const [before, after] = [await build(), await build({ imported: 'c' })];

        const names = [before, after].map(({ result }) => result.externals[0]!.outFileName);
        expect(names[0]).not.toBe(names[1]);
      });
    });

    // core#177: the list adapters copy from, and the one integrity is computed over.
    it('reports every written file with the platform of its bundle', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await chunkedBuild(mem, 'export const a = 1;\n', false, { platform: 'node' });

      const chunk = result.externals.find(e => e.packageName.startsWith('@nf-internal/'))!;
      expect(result.outputFiles.map(f => f.fileName).sort()).toEqual(
        [result.externals[0]!.outFileName, chunk.outFileName, `${chunk.outFileName}.map`].sort()
      );
      expect(result.outputFiles.every(f => f.platform === 'node')).toBe(true);
      for (const { fileName } of result.outputFiles) {
        expect(mem.isFile(path.join('/ws/dist', fileName))).toBe(true);
      }
    });

    it.each([false, true])(
      'keeps the integrity keys equal to the written scripts (denseChunking: %s)',
      async denseChunking => {
        const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

        const result = await chunkedBuild(mem, 'export const a = 1;\n', denseChunking, {
          integrityHashes: true,
        });

        expect(Object.keys(result.integrity!).sort()).toEqual(
          result.outputFiles
            .map(f => f.fileName)
            .filter(f => f.endsWith('.js'))
            .sort()
        );
      }
    );

    // A warm build is the common case, so a node bundle's cache hit must not turn into browser:
    // its built-ins would then be reported.
    it.each(['browser', 'node'] as const)(
      'reports the same files and integrity on a cache hit as on the fresh build (%s)',
      async platform => {
        const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
        const opts = { integrityHashes: true, cache: true, platform };

        const fresh = await chunkedBuild(mem, 'export const a = 1;\n', false, opts);
        const cached = await chunkedBuild(mem, 'export const a = 1;\n', false, opts);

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

    // An adapter that names entries itself: taken for a chunk, the entry was renamed by content and
    // published under `chunks`, while remoteEntry.json and the cache pointed at a file never written.
    it('rejects an entry the adapter did not write under its outName', async () => {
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
      ).rejects.toThrow(/No build result found for 'foo\..*\.js'/);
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

        expect(result.externals).toHaveLength(1);
        const { outFileName } = result.externals[0]!;
        expect(outFileName).toMatch(dev ? /^foo-abc123\.js$/ : /^foo-abc123\.[^.]+\.js$/);
        expect(result.chunks).toBeUndefined();
        expect(mem.isFile(path.join('/ws/dist', outFileName))).toBe(true);
      }
    );

    it('recomputes the same integrity on a cache hit whose metadata has none', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');
      const opts = { integrityHashes: true, cache: true };
      const fresh = await chunkedBuild(mem, 'export const a = 1;\n', false, opts);
      const metaFile = path.join('/cache', 'shared.meta.json');
      const { integrity: _dropped, ...meta } = JSON.parse(mem.readText(metaFile));
      mem.setFile(metaFile, JSON.stringify(meta));

      const cached = await chunkedBuild(mem, 'export const a = 1;\n', false, opts);

      expect(cached.adapter.calls.build).toHaveLength(0);
      expect(cached.integrity).toEqual(fresh.integrity);
    });

    it.each([false, true])(
      'copies an emitted asset but never publishes or hashes it (denseChunking: %s)',
      async denseChunking => {
        const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

        const result = await chunkedBuild(mem, 'export const a = 1;\n', denseChunking, {
          integrityHashes: true,
          asset: true,
        });

        expect(result.outputFiles.map(f => f.fileName)).toContain('foo.css');
        expect(mem.readText('/ws/dist/foo.css')).toBe('.foo{}');
        expect(result.externals.map(e => e.outFileName)).not.toContain('foo.css');
        expect(Object.values(result.chunks ?? {}).flat()).not.toContain('foo.css');
        expect(Object.keys(result.integrity!)).not.toContain('foo.css');
      }
    );

    it('gives two builds the same chunk name exactly when the chunk bytes agree', async () => {
      const same = await chunkedBuild(
        createMemoryIo().setFile(ROOT_PKG, '{}'),
        'export const a = 1;\n',
        true
      );
      const again = await chunkedBuild(
        createMemoryIo().setFile(ROOT_PKG, '{}'),
        'export const a = 1;\n',
        true
      );
      const other = await chunkedBuild(
        createMemoryIo().setFile(ROOT_PKG, '{}'),
        'export const a = 2;\n',
        true
      );

      expect(same.chunks!['shared']).toEqual(again.chunks!['shared']);
      expect(same.chunks!['shared']).not.toEqual(other.chunks!['shared']);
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
        makeFedOptions({ cacheExternalArtifacts: true }),
        [],
        BUILD_OPTIONS
      );
    };

    // core#153: the map used to keep its version-based name while the entry was re-hashed.
    it('renames the map with the entry and points the comment at it', async () => {
      const mem = createMemoryIo().setFile(ROOT_PKG, '{}');

      const result = await mappedBuild(mem);

      const outFileName = result.externals[0]!.outFileName;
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

      const outFileName = result.externals[0]!.outFileName;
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

      expect(mapped.externals[0]!.outFileName).toBe(plain.externals[0]!.outFileName);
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
        async setup(_name, opts) {
          outdir = opts.outdir;
          outName = opts.entryPoints[0]!.outName;
        },
        async build() {
          mem.writeText(path.join(outdir, chunk), 'export const g = 1;\n');
          mem.writeText(path.join(outdir, outName), `import('./${chunk}');\n`);
          if (++written === 2) release();
          await barrier;
          return [{ fileName: path.join(outdir, outName) }, { fileName: path.join(outdir, chunk) }];
        },
        async dispose() {},
      };
    };

    const pkg = (name: string): Record<string, NormalizedExternalConfig> => ({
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
      result.externals.find(e => e.packageName !== 'a' && e.packageName !== 'b')!.outFileName;
    expect(chunkOf(a)).toBe(chunkOf(b));
    expect(mem.isFile(path.join('/cache', 'browser-a', chunkOf(a)))).toBe(true);
    expect(mem.isFile(path.join('/cache', 'browser-b', chunkOf(b)))).toBe(true);
    expect(mem.isFile(path.join('/ws/dist', chunkOf(a)))).toBe(true);
  });
});

// core#195: a secondary published only because of keepAll may import an uninstalled optional
// peer; the bundle fails, and the notice should name that cause next to the Node.js one.
describe('bundleSharedCore error notice', () => {
  function entry(entryPoint: string, includeSecondaries?: boolean): NormalizedExternalConfig {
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
    sharedBundles: Record<string, NormalizedExternalConfig>,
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
