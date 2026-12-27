import { DEFAULT_CHUNK_FILES } from '../../domain/core/chunk.js';
import { describe, expect, it, vi } from 'vitest';
import * as crypto from 'crypto';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  cacheEntryCore,
  getChecksumCore,
  getFilename,
  prepareCacheCore,
  type CacheMetadata,
  type FeatureFlags,
} from './cache-persistence.js';
import { bundleSharedCore } from '../build/bundle-shared.js';
import { createFakeBuildAdapter } from '../build/__test-helpers__/fake-build-adapter.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import { resolveSharedConfig } from '../../config/resolve-shared.js';
import { helpersFor } from '../../config/__test-helpers__/config-helpers.js';
import semver from 'semver';
import { logger } from '../../utils/logger.js';
import { sharedBundleOf } from '../../utils/normalize.js';
import type { NormalizedSharedPackage } from '../../domain/config/dependency-config.contract.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import {
  groupMappingPackages,
  mappingEntryOf,
  mappingTable,
} from '../../config/select-mappings.js';
import { versionMappingPackages } from '../../config/mapping-version.js';

// A package with no entry point listed; rows that key the list set it.
const ext = (version = 'auto', over: Partial<NormalizedSharedPackage> = {}) =>
  ({
    requiredVersion: { version: semver.coerce(version)?.version },
    entryPoints: {},
    ...over,
  }) as NormalizedSharedPackage;

const meta = (over: Partial<CacheMetadata> = {}): CacheMetadata => ({
  checksum: 'abc',
  entries: {},
  files: [],
  chunks: [],
  builtBareImports: [],
  loadedForNames: false,
  keptBareImports: [],
  installedDependencies: [],
  ...over,
});

describe('getFilename', () => {
  it('adds a .meta.json suffix', () => {
    expect(getFilename('shared')).toBe('shared.meta.json');
  });

  it('inserts a .dev marker in dev mode', () => {
    expect(getFilename('shared', true)).toBe('shared.dev.meta.json');
  });

  // A '-dev' marker gave a package named `pool` in dev and pool 'dev' in production one entry.
  it("keeps a dev bundle apart from a bundle whose name ends in '-dev'", () => {
    const pkg = { build: 'package' } as const;
    const devPackage = getFilename(sharedBundleOf('pool', pkg, 'browser'), true);
    const devPool = getFilename(
      sharedBundleOf('x', { ...pkg, build: 'pool', pool: 'dev' }, 'browser')
    );

    expect(devPackage).toBe('pool-ffbafa4f.dev.meta.json');
    expect(devPool).toBe('dev-ab9449dc.meta.json');
  });
});

describe('getChecksumCore', () => {
  const io = createMemoryIo();

  it('is deterministic and independent of key insertion order', () => {
    const a = getChecksumCore(
      io,
      '/ws',
      { react: ext('18'), rxjs: ext('7') },
      DEFAULT_CHUNK_FILES,
      '0'
    );
    const b = getChecksumCore(
      io,
      '/ws',
      { rxjs: ext('7'), react: ext('18') },
      DEFAULT_CHUNK_FILES,
      '0'
    );
    expect(a).toBe(b);
  });

  it('changes when the dev flag changes', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0')).not.toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '1')
    );
  });

  it('changes when a version changes', () => {
    expect(getChecksumCore(io, '/ws', { react: ext('18') }, DEFAULT_CHUNK_FILES, '0')).not.toBe(
      getChecksumCore(io, '/ws', { react: ext('19') }, DEFAULT_CHUNK_FILES, '0')
    );
  });

  it('changes when the builder version changes', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '1.0.0')).not.toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '1.0.1')
    );
  });

  it('changes when any single feature flag flips', () => {
    const base = { react: ext('18') };
    const flags = {
      integrityHashes: false,
    };
    const allOff = getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '1.0.0', flags);

    for (const flag of Object.keys(flags) as Array<keyof typeof flags>) {
      expect(
        getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '1.0.0', {
          ...flags,
          [flag]: true,
        })
      ).not.toBe(allOff);
    }
  });

  // strictImports only decides whether the output check throws, after the shared bundles are built.
  it('leaves the checksum unchanged when strictImports toggles, while a bundle flag still keys', () => {
    const base = { react: ext('18') };
    const at = (flags: FeatureFlags) =>
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '1.0.0', flags);

    expect(at({ integrityHashes: true, strictImports: true })).toBe(
      at({ integrityHashes: true, strictImports: false })
    );
    expect(at({ integrityHashes: true })).toBe(at({ integrityHashes: true, strictImports: true }));
    expect(at({ integrityHashes: false, strictImports: true })).not.toBe(
      at({ integrityHashes: true, strictImports: true })
    );
  });

  // importGraph only adds to remoteEntry.json what the published files already show.
  it('leaves the checksum unchanged when importGraph toggles', () => {
    const at = (flags: FeatureFlags) =>
      getChecksumCore(io, '/ws', { react: ext('18') }, DEFAULT_CHUNK_FILES, '0', '1.0.0', flags);

    expect(at({ importGraph: true })).toBe(at({ importGraph: false }));
    expect(at({ importGraph: true })).toBe(at({}));
  });

  // A flag present-and-false must not hash like a flag absent: adding a flag to the contract has
  // to invalidate, even when it defaults off.
  it('distinguishes an explicitly disabled flag from an absent one', () => {
    const base = { react: ext('18') };
    expect(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '1.0.0', {
        integrityHashes: false,
      })
    ).not.toBe(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '1.0.0', {}));
  });

  // Records are made from the config at assembly, so a field only remoteEntry.json reads cannot
  // make a cached bundle stale (S07-6).
  it.each([
    ['requiredVersion', { requiredVersion: '^2.0.0' }, { requiredVersion: '>=2.0.0' }],
    ['singleton', { singleton: true }, { singleton: false }],
    ['strictVersion', { strictVersion: true }, { strictVersion: false }],
    ['shareScope', { shareScope: 'a' }, { shareScope: 'b' }],
    ['pool', { pool: 'critical' }, { pool: 'lazy' }],
    ['preload', { preload: true as const }, {}],
  ])('leaves the checksum alone when %s changes', (_field, left, right) => {
    const at = (over: Partial<NormalizedSharedPackage>) =>
      getChecksumCore(io, '/ws', { react: ext('18', over) }, DEFAULT_CHUNK_FILES, '0');

    expect(at(left)).toBe(at(right));
  });

  // Its file is keyed by path and esm only, and it has no install, so its version is what moves.
  it("misses when a custom entry's version is bumped", () => {
    const custom = (version: string) => ({
      env: ext(version, { custom: { file: '/ws/vendor/env.js', esm: true } }),
    });
    const at = (version: string) =>
      getChecksumCore(
        io,
        '/ws',
        custom(version),
        DEFAULT_CHUNK_FILES,
        '0',
        '',
        {},
        { env: '' },
        {
          env: '',
        }
      );

    expect(at('1.0.0')).not.toBe(at('1.0.1'));
  });

  // A newly published secondary must not hit a bundle that lacks its file.
  it('misses when an entry point of a package is added or removed', () => {
    const at = (...keys: string[]) =>
      getChecksumCore(
        io,
        '/ws',
        { react: ext('18', { entryPoints: Object.fromEntries(keys.map(k => [k, {}])) }) },
        DEFAULT_CHUNK_FILES,
        '0'
      );

    expect(at('react', 'react/jsx-runtime')).not.toBe(at('react'));
    expect(at('react/jsx-runtime', 'react')).toBe(at('react', 'react/jsx-runtime'));
  });

  it('misses when a member is added to a pool', () => {
    const at = (packages: Record<string, NormalizedSharedPackage>) =>
      getChecksumCore(io, '/ws', packages, DEFAULT_CHUNK_FILES, '0');

    expect(at({ react: ext('18'), rxjs: ext('7') })).not.toBe(at({ react: ext('18') }));
  });

  // Unencoded, `react~18.0.0` with no install read like `react` installed at 18.0.0.
  it('does not let a name forge a segment', () => {
    const forged = getChecksumCore(io, '/ws', { 'react~18.0.0': ext() }, DEFAULT_CHUNK_FILES, '0');
    const real = getChecksumCore(
      io,
      '/ws',
      { react: ext() },
      DEFAULT_CHUNK_FILES,
      '0',
      '',
      {},
      {},
      { react: '18.0.0' }
    );

    expect(forged).not.toBe(real);
  });

  // One tuple per package: name, entry points, installed version, pinned version, custom file,
  // package.json and signal.
  it('matches a hand-computed sha256', () => {
    const expected = crypto
      .createHash('sha256')
      .update(
        'deps:["react",["react"],"18.0.0","18.0.0",null,"node_modules/react/package.json",""]' +
          ':dev=0:builder=2.0.0:features=integrityHashes=1'
      )
      .digest('hex');
    expect(
      getChecksumCore(
        io,
        '/ws',
        {
          react: ext('18.0.0', {
            entryPoints: { react: {} },
            packageJson: '/ws/node_modules/react/package.json',
          }),
        },
        DEFAULT_CHUNK_FILES,
        '0',
        '2.0.0',
        { integrityHashes: true },
        { react: '' },
        { react: '18.0.0' }
      )
    ).toBe(expected);
  });

  // Registry-dep regression guard: an empty content-signal map must not perturb the hash.
  it('is byte-identical whether contentSignals is omitted or empty', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0', {}, {})).toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0')
    );
  });

  it('changes when a content signal is added for a (linked) package', () => {
    const base = { '@scope/lib': ext('1.0.0') };
    expect(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '', {}, { '@scope/lib': '111' })
    ).not.toBe(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0'));
  });

  it('is byte-identical whether resolvedVersions is omitted or empty', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0', {}, {}, {})).toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0')
    );
  });

  // The bug this guards: a cached record's version once stayed put while the install moved.
  it('changes when the installed version changes under one record version', () => {
    const base = { react: ext('18.0.0') };
    const at = (installed: string) =>
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '', {}, {}, { react: installed });

    expect(at('18.0.0')).not.toBe(at('18.0.8'));
  });

  // requiredVersion: { version } overrides the record's version; the install stays the same.
  it('changes when only the override changes', () => {
    const at = (version: string) =>
      getChecksumCore(
        io,
        '/ws',
        { react: ext(version) },
        DEFAULT_CHUNK_FILES,
        '0',
        '',
        {},
        {},
        { react: '18.0.8' }
      );

    expect(at('18.0.0')).not.toBe(at('18.0.5'));
  });

  // A custom entry's file replaces resolution, so a pinned version cannot tell two entry points
  // apart: switching a locale from .js to .mjs at the same version used to replay the old bundle.
  it("changes with a custom entry's file at an unchanged version", () => {
    const withEntry = (entryPoint: string) => ({
      react: { ...ext('18'), custom: { file: entryPoint, esm: true } },
    });
    expect(
      getChecksumCore(io, '/ws', withEntry('locales/nl.js'), DEFAULT_CHUNK_FILES, '0')
    ).not.toBe(getChecksumCore(io, '/ws', withEntry('locales/nl.mjs'), DEFAULT_CHUNK_FILES, '0'));
    expect(
      getChecksumCore(io, '/ws', withEntry('locales/nl.js'), DEFAULT_CHUNK_FILES, '0')
    ).not.toBe(getChecksumCore(io, '/ws', { react: ext('18') }, DEFAULT_CHUNK_FILES, '0'));
  });

  // A custom entry reaches the key as the custom field normalize builds.
  it('changes with the esm flag of a custom entry', () => {
    const custom = (esm: boolean) => {
      const memory = createMemoryIo().setFile('/ws/package.json', '{}');
      const custom = { 'my-lib': { entryPoint: 'vendor/my-lib.js', version: '1.0.0', esm } };
      const shared = resolveSharedConfig(
        { io: memory, repo: createPackageJsonRepository(memory) },
        { shared: { custom }, platform: 'browser' },
        '/ws',
        []
      );
      return shared;
    };

    expect(getChecksumCore(io, '/ws', custom(true), DEFAULT_CHUNK_FILES, '0')).not.toBe(
      getChecksumCore(io, '/ws', custom(false), DEFAULT_CHUNK_FILES, '0')
    );
  });

  describe('adapter key', () => {
    const base = { react: ext('18') };
    const withKey = (key?: Parameters<typeof getChecksumCore>[9]) =>
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0', {}, {}, {}, key);

    // Adapters that do not declare a key must keep hitting caches written before it existed.
    it('is byte-identical to the pre-adapter-key checksum when omitted', () => {
      expect(withKey()).toBe(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0'));
    });

    it('changes when the adapter identity changes', () => {
      expect(withKey({ adapter: 'a@1.0.0' })).not.toBe(withKey({ adapter: 'a@1.0.1' }));
      expect(withKey({ adapter: 'a@1.0.0' })).not.toBe(withKey());
    });

    it('changes when an option value changes', () => {
      expect(withKey({ adapter: 'a@1', options: { sourcemap: true } })).not.toBe(
        withKey({ adapter: 'a@1', options: { sourcemap: false } })
      );
    });

    it('is independent of option insertion order', () => {
      expect(withKey({ adapter: 'a@1', options: { target: 'es2022', sourcemap: true } })).toBe(
        withKey({ adapter: 'a@1', options: { sourcemap: true, target: 'es2022' } })
      );
    });

    // Values are JSON-encoded; plain string concatenation would collapse these.
    it('distinguishes values of different types with the same text', () => {
      const keys = [1, '1', true, 'true'].map(v => withKey({ adapter: 'a@1', options: { x: v } }));
      expect(new Set(keys).size).toBe(4);
    });

    it('does not let a value forge another option', () => {
      expect(withKey({ adapter: 'a@1', options: { a: '1","b":"2' } })).not.toBe(
        withKey({ adapter: 'a@1', options: { a: '1', b: '2' } })
      );
    });
  });

  // Adding an external changes what a shared bundle inlines, so a cached bundle that inlined it
  // must miss (it used to be served stale).
  describe('externals', () => {
    const base = { react: ext('18') };
    const withExternals = (externals?: string[]) =>
      getChecksumCore(
        io,
        '/ws',
        base,
        DEFAULT_CHUNK_FILES,
        '0',
        '2.0.0',
        {},
        {},
        {},
        undefined,
        externals
      );

    it('is byte-identical to the checksum before externals were hashed when there are none', () => {
      expect(withExternals([])).toBe(
        getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0')
      );
    });

    it('changes when an external is added', () => {
      expect(withExternals(['react', 'host-sdk'])).not.toBe(withExternals(['react']));
    });

    it('is independent of order and duplicates', () => {
      expect(withExternals(['b', 'a', 'a'])).toBe(withExternals(['a', 'b']));
    });
  });

  // `chunks` decides which files a bundle writes, so a bundle cached under the other value is stale
  // (core#216).
  describe('chunks', () => {
    const base = { react: ext('18') };
    const withChunks = (chunks?: boolean) =>
      getChecksumCore(
        io,
        '/ws',
        base,
        DEFAULT_CHUNK_FILES,
        '0',
        '2.0.0',
        {},
        {},
        {},
        undefined,
        [],
        chunks
      );

    it('is byte-identical to the checksum before chunks was hashed when omitted', () => {
      expect(withChunks()).toBe(
        getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_FILES, '0', '2.0.0')
      );
    });

    it('changes when chunks flips', () => {
      expect(withChunks(true)).not.toBe(withChunks(false));
    });

    it('distinguishes either value from an absent one', () => {
      expect(withChunks(true)).not.toBe(withChunks());
      expect(withChunks(false)).not.toBe(withChunks());
    });
  });

  it('changes when a content signal changes but is stable when it does not', () => {
    const base = { '@scope/lib': ext('1.0.0') };
    const a = getChecksumCore(
      io,
      '/ws',
      base,
      DEFAULT_CHUNK_FILES,
      '0',
      '',
      {},
      { '@scope/lib': '111' }
    );
    const b = getChecksumCore(
      io,
      '/ws',
      base,
      DEFAULT_CHUNK_FILES,
      '0',
      '',
      {},
      { '@scope/lib': '222' }
    );
    const aAgain = getChecksumCore(
      io,
      '/ws',
      base,
      DEFAULT_CHUNK_FILES,
      '0',
      '',
      {},
      { '@scope/lib': '111' }
    );
    expect(a).not.toBe(b);
    expect(a).toBe(aAgain);
  });
});

// getChecksumCore must keep producing the key bundleShared stores, so the key can be computed up
// front (a re-added public helper would wrap it).
describe('getChecksumCore parity with bundleShared', () => {
  // bundleShared reads the builder version from the nearest package.json above its own file.
  const BUILDER_PKG = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../package.json'
  );

  it('equals the checksum bundleShared stores for the same bundle', async () => {
    const mem = createMemoryIo()
      .setFile(BUILDER_PKG, JSON.stringify({ version: '9.9.9' }))
      .setFile('/ws/package.json', JSON.stringify({ name: 'app', dependencies: { foo: '^2.0.0' } }))
      .setFile(
        '/ws/node_modules/foo/package.json',
        JSON.stringify({ name: 'foo', version: '2.3.4', type: 'module', exports: './index.js' })
      )
      .setFile('/ws/node_modules/foo/index.js', 'export {};');
    const adapterKey = { adapter: 'fake', options: { target: 'es2022' } };
    const adapter = { ...createFakeBuildAdapter({ io: mem }), sharedCacheKey: adapterKey };
    const shared = clustered({
      foo: {
        version: '2.0.0',
        build: 'package',
        packageJson: '/ws/node_modules/foo/package.json',
      },
    });
    const config: NormalizedFederationConfig = {
      name: 'app',
      exposes: {},
      shared,
      sharedMappings: {},
      externals: ['host-sdk'],
      platform: 'browser',
      chunkFiles: { prefix: 'chunk-', relative: true },
      features: {
        integrityHashes: false,
        strictImports: false,
      },
    };
    const bareImports = ['foo', 'rxjs', 'host-sdk'];

    await bundleSharedCore(
      { io: mem, repo: createPackageJsonRepository(mem) },
      {
        platform: 'browser',
        bundleName: 'vendor-bundle',
        chunks: true,
        packages: shared,
        bareImports,
      },
      config,
      {
        workspaceRoot: '/ws',
        outputPath: 'dist',
        federationConfig: 'federation.config.js',
        dev: false,
        federationCache: { cachePath: '/cache' },
        adapter,
        entryPoints: [],
      }
    );

    const stored = JSON.parse(mem.readText('/cache/vendor-bundle.meta.json')).checksum;
    expect(
      getChecksumCore(
        mem,
        '/ws',
        shared,
        config.chunkFiles,
        '0',
        '9.9.9',
        config.features,
        { foo: '' },
        { foo: '2.3.4' },
        adapterKey,
        ['host-sdk'],
        true
      )
    ).toBe(stored);
  });
});

// The normalized config holds absolute paths (packageJson, a custom entryPoint, a mapping's entry
// point, an absolute exposed file); the key and the names must not. The input goes through normalize, so every path it records is covered.
describe('a workspace at two roots', () => {
  // Through normalize's mapping steps, from an `entries` path relative to the root.
  const mappingsAt = (root: string) => {
    const packages = { '@ws/ui': { version: '1.0.0', entries: { '@ws/ui': 'libs/ui/index.ts' } } };
    const io = createMemoryIo();
    return versionMappingPackages(
      io,
      groupMappingPackages(mappingTable(io, packages, root), mappingEntryOf(packages)),
      root,
      name => name
    );
  };

  const BUILDER_PKG = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../package.json'
  );

  async function build(root: string, { barAt = 'vendor/bar', dev = false } = {}) {
    const json = (file: string, content: unknown) =>
      mem.setFile(path.join(root, file), JSON.stringify(content));
    const mem = createMemoryIo().setFile(BUILDER_PKG, JSON.stringify({ version: '9.9.9' }));
    json('package.json', { dependencies: { foo: '^2.0.0' } });
    json('node_modules/foo/package.json', {
      name: 'foo',
      version: '2.3.4',
      type: 'module',
      exports: './index.js',
    });
    mem.setFile(path.join(root, 'node_modules/foo/index.js'), 'export {};');
    json(`${barAt}/package.json`, {
      name: 'bar',
      version: '1.0.0',
      type: 'module',
      exports: './index.js',
    });
    mem.setFile(path.join(root, barAt, 'index.js'), 'export {};');
    mem.setFile(path.join(root, 'vendor/legacy.js'), 'export {};');

    const repo = createPackageJsonRepository(mem);
    const declared = await helpersFor(mem)
      .fromPackageJson('package.json', {
        singleton: true,
        strictVersion: true,
        requiredVersion: 'auto',
      })
      .override({ bar: { packageJson: `${barAt}/package.json`, requiredVersion: '^1.0.0' } })
      .custom({ legacy: { entryPoint: 'vendor/legacy.js', version: '1.0.0', esm: true } })
      .get({ workspaceRoot: root });
    const shared = resolveSharedConfig(
      { io: mem, repo },
      { shared: declared, platform: 'browser' },
      root,
      []
    );
    expect(Object.keys(shared).sort()).toEqual(['bar', 'foo', 'legacy']);

    const config: NormalizedFederationConfig = {
      name: 'app',
      exposes: { './Cmp': { file: path.join(root, 'src/cmp.ts') } },
      shared,
      sharedMappings: mappingsAt(root),
      externals: [],
      platform: 'browser',
      chunkFiles: DEFAULT_CHUNK_FILES,
      features: {
        integrityHashes: false,
        strictImports: false,
      },
    };
    const cachePath = path.join(root, 'cache');
    const result = await bundleSharedCore(
      { io: mem, repo },
      {
        platform: 'browser',
        bundleName: 'vendor-bundle',
        chunks: true,
        packages: shared,
        bareImports: Object.values(shared).flatMap(pkg => Object.keys(pkg.entryPoints)),
      },
      config,
      {
        workspaceRoot: root,
        outputPath: 'dist',
        federationConfig: 'federation.config.js',
        dev,
        federationCache: { cachePath },
        adapter: createFakeBuildAdapter({ io: mem }),
        entryPoints: [],
      }
    );
    const checksum = JSON.parse(
      mem.readText(path.join(cachePath, `vendor-bundle${dev ? '.dev' : ''}.meta.json`))
    ).checksum;
    return { checksum, files: result.entries };
  }

  it.each([false, true])('gets one checksum and one set of output names (dev: %s)', async dev => {
    expect(await build(path.resolve('/ws-a'), { dev })).toEqual(
      await build(path.resolve('/ws-b'), { dev })
    );
  });

  it('misses the cache when a package is read from another package.json', async () => {
    const placed = await build(path.resolve('/ws'));
    const moved = await build(path.resolve('/ws'), { barAt: 'vendor/bar-fork' });
    expect(moved.checksum).not.toBe(placed.checksum);
  });
});

describe('cacheEntryCore', () => {
  it('keeps the metadata in the cache root and the artifacts in a folder per bundle', () => {
    expect(cacheEntryCore(createMemoryIo(), '/cache', 'vendor-bundle').dir).toBe(
      path.join('/cache', 'vendor-bundle')
    );
    expect(cacheEntryCore(createMemoryIo(), '/cache', 'vendor-bundle', true).dir).toBe(
      path.join('/cache', 'vendor-bundle.dev')
    );
  });

  it('round-trips metadata via persist/getMetadata', () => {
    const io = createMemoryIo();
    const entry = cacheEntryCore(io, '/cache', 'x');
    io.setFile('/cache/x/a.js', 'A');
    entry.persist(meta({ checksum: 'sum1', files: ['a.js'] }));
    expect(io.isFile('/cache/x.meta.json')).toBe(true);
    expect(entry.getMetadata('sum1')).toEqual(meta({ checksum: 'sum1', files: ['a.js'] }));
  });

  it('returns undefined when the checksum does not match', () => {
    const io = createMemoryIo();
    const entry = cacheEntryCore(io, '/cache', 'x');
    entry.persist(meta({ checksum: 'sum1' }));
    expect(entry.getMetadata('other')).toBeUndefined();
  });

  // Two configs with one `name` get one cache folder (normalize-options.spec.ts). Each build
  // overwrites the other's metadata, so each cold-misses instead of replaying it. That is the
  // documented limit behind "name must be unique per workspace", not a guard.
  it('lets two builds sharing one cache folder cold-miss each other', () => {
    const io = createMemoryIo();
    const host = cacheEntryCore(io, '/cache/app', 'vendor-bundle');
    const remote = cacheEntryCore(io, '/cache/app', 'vendor-bundle');

    host.persist(meta({ checksum: 'host' }));
    remote.persist(meta({ checksum: 'remote' }));

    expect(host.getMetadata('host')).toBeUndefined();
    expect(remote.getMetadata('remote')).toBeDefined();
  });

  it('returns undefined when the metadata file is missing', () => {
    const entry = cacheEntryCore(createMemoryIo(), '/cache', 'x');
    expect(entry.getMetadata('sum1')).toBeUndefined();
  });

  it('copyFiles creates the output dir and copies the recorded files from the bundle folder', () => {
    const io = createMemoryIo().setFile('/cache/x/a.js', 'A');
    const entry = cacheEntryCore(io, '/cache', 'x');

    entry.copyFiles('/dist', meta({ files: ['a.js'] }));

    expect(io.isFile('/dist/a.js')).toBe(true);
    expect(io.readText('/dist/a.js')).toBe('A');
  });

  // A reaped cache used to degrade into a silently incomplete dist.
  it('copyFiles throws when a recorded file is missing from the cache', () => {
    const io = createMemoryIo().setFile('/cache/x/a.js', 'A');
    const entry = cacheEntryCore(io, '/cache', 'x');

    expect(() => entry.copyFiles('/dist', meta({ files: ['a.js', 'missing.js'] }))).toThrow(
      /'missing\.js'.*is missing/
    );
  });

  it('clear creates the bundle folder when it does not exist', () => {
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const io = createMemoryIo();
    cacheEntryCore(io, '/cache', 'x').clear();
    expect(io.isDirectory('/cache/x')).toBe(true);
  });

  it('clear removes the bundle folder, including files the metadata does not list, and the metadata file', () => {
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile('/cache/x/a.js', 'A')
      .setFile('/cache/x/.nf-cjs-entries/e.js', 'E')
      .setFile('/cache/x.meta.json', JSON.stringify(meta({ files: ['a.js'] })));

    cacheEntryCore(io, '/cache', 'x').clear();

    expect(io.isFile('/cache/x/a.js')).toBe(false);
    expect(io.isFile('/cache/x/.nf-cjs-entries/e.js')).toBe(false);
    expect(io.isFile('/cache/x.meta.json')).toBe(false);
    expect(io.isDirectory('/cache/x')).toBe(true);
  });

  // Before per-bundle folders, two bundles listing one content-named chunk shared the file, and
  // clearing one deleted the other's.
  it("clear leaves another bundle's chunk of the same name alone", () => {
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile('/cache/a/graphql-MTXZ34YT.js', 'G')
      .setFile('/cache/a.meta.json', JSON.stringify(meta({ files: ['graphql-MTXZ34YT.js'] })))
      .setFile('/cache/b/graphql-MTXZ34YT.js', 'G')
      .setFile('/cache/b.meta.json', JSON.stringify(meta({ files: ['graphql-MTXZ34YT.js'] })));

    cacheEntryCore(io, '/cache', 'a').clear();

    const b = cacheEntryCore(io, '/cache', 'b');
    expect(() => b.copyFiles('/dist', b.getMetadata('abc')!)).not.toThrow();
  });
});

describe('prepareCacheCore', () => {
  const stamp = (io: ReturnType<typeof createMemoryIo>) =>
    JSON.parse(io.readText('/cache/.nf-cache.json'));

  // A cache without a stamp predates per-bundle folders: the flat layout kept chunks loose in the
  // root. Dropping the metadata is enough to make every entry miss; the loose files are orphans.
  it('drops only the cache entries of a folder without a stamp', () => {
    const io = createMemoryIo()
      .setFile('/cache/shared.meta.json', '{}')
      .setFile('/cache/shared.dev.meta.json', '{}')
      .setFile('/cache/shared.dev/a.js', 'A')
      .setFile('/cache/foo.ABC.js', 'F');

    prepareCacheCore(io, '/cache', '4.8.0');

    const files = io.files().filter(f => f.startsWith(path.resolve('/cache')));
    expect(files.sort()).toEqual(
      ['/cache/.nf-cache.json', '/cache/foo.ABC.js'].map(f => path.resolve(f).replace(/\\/g, '/'))
    );
    expect(stamp(io)).toEqual({ layout: 9, version: '4.8.0' });
  });

  // A misdirected cachePath ('.' with project 'src') must not delete the folder it lands on.
  it('leaves a folder without a stamp intact when it holds no cache entries', () => {
    const io = createMemoryIo().setFile('/cache/main.ts', 'M').setFile('/cache/app/app.ts', 'A');

    prepareCacheCore(io, '/cache', '4.8.0');

    expect(io.isFile('/cache/main.ts')).toBe(true);
    expect(io.isFile('/cache/app/app.ts')).toBe(true);
    expect(stamp(io)).toEqual({ layout: 9, version: '4.8.0' });
  });

  it('keeps the cache when only the patch version changed', () => {
    const io = createMemoryIo().setFile('/cache/x/a.js', 'A');
    prepareCacheCore(io, '/cache', '4.8.0');
    io.setFile('/cache/x/a.js', 'A');

    prepareCacheCore(io, '/cache', '4.8.3');

    expect(io.isFile('/cache/x/a.js')).toBe(true);
    expect(stamp(io).version).toBe('4.8.0');
  });

  it('purges the cache when the minor version changed', () => {
    const io = createMemoryIo();
    prepareCacheCore(io, '/cache', '4.8.0');
    io.setFile('/cache/x/a.js', 'A');

    prepareCacheCore(io, '/cache', '4.9.0');

    expect(io.isFile('/cache/x/a.js')).toBe(false);
    expect(stamp(io).version).toBe('4.9.0');
  });

  // Layout 2 metadata carries per-bundle chunk lists and record bundle names, which no build reads;
  // layout 4 metadata holds shared records instead of entry files; layout 6 bundles import their
  // chunks as `@nf-internal/<stem>`, which no import map maps any more.
  it.each([2, 4, 6])(
    'purges the cache when the layout changed under the same minor (%s)',
    layout => {
      const io = createMemoryIo()
        .setFile('/cache/.nf-cache.json', JSON.stringify({ layout, version: '4.8.0' }))
        .setFile('/cache/x/a.js', 'A');

      prepareCacheCore(io, '/cache', '4.8.0');

      expect(io.isFile('/cache/x/a.js')).toBe(false);
    }
  );

  it('purges the cache when the stamp cannot be parsed', () => {
    const io = createMemoryIo()
      .setFile('/cache/.nf-cache.json', 'not json')
      .setFile('/cache/x/a.js', 'A');

    prepareCacheCore(io, '/cache', '4.8.0');

    expect(io.isFile('/cache/x/a.js')).toBe(false);
  });
});
