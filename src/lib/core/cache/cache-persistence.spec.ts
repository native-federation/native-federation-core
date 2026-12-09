import { DEFAULT_CHUNK_NAMES } from '../../domain/core/chunk.js';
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
import { logger } from '../../utils/logger.js';
import type { SharedEntry } from '../../domain/config/dependency-config.contract.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';
import { sharedEntries } from '../../config/shared-entries.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import {
  groupMappingPackages,
  mappingEntryOf,
  mappingTable,
} from '../../config/select-mappings.js';
import { versionMappingPackages } from '../../config/mapping-version.js';

const ext = (version?: string) => ({ version }) as SharedEntry;

const meta = (over: Partial<CacheMetadata> = {}): CacheMetadata => ({
  checksum: 'abc',
  shared: [],
  files: [],
  builtBareImports: [],
  keptBareImports: [],
  ...over,
});

describe('getFilename', () => {
  it('adds a .meta.json suffix', () => {
    expect(getFilename('shared')).toBe('shared.meta.json');
  });

  it('inserts a -dev marker in dev mode', () => {
    expect(getFilename('shared', true)).toBe('shared-dev.meta.json');
  });
});

describe('getChecksumCore', () => {
  const io = createMemoryIo();

  it('is deterministic and independent of key insertion order', () => {
    const a = getChecksumCore(
      io,
      '/ws',
      { react: ext('18'), rxjs: ext('7') },
      DEFAULT_CHUNK_NAMES,
      '0'
    );
    const b = getChecksumCore(
      io,
      '/ws',
      { rxjs: ext('7'), react: ext('18') },
      DEFAULT_CHUNK_NAMES,
      '0'
    );
    expect(a).toBe(b);
  });

  it('changes when the dev flag changes', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0')).not.toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '1')
    );
  });

  it('changes when a version changes', () => {
    expect(getChecksumCore(io, '/ws', { react: ext('18') }, DEFAULT_CHUNK_NAMES, '0')).not.toBe(
      getChecksumCore(io, '/ws', { react: ext('19') }, DEFAULT_CHUNK_NAMES, '0')
    );
  });

  it('changes when the builder version changes', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0')).not.toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.1')
    );
  });

  it('changes when any single feature flag flips', () => {
    const base = { react: ext('18') };
    const flags = {
      ignoreUnusedDeps: false,
      integrityHashes: false,
    };
    const allOff = getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0', flags);

    for (const flag of Object.keys(flags) as Array<keyof typeof flags>) {
      expect(
        getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0', {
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
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0', flags);

    expect(at({ ignoreUnusedDeps: true, strictImports: true })).toBe(
      at({ ignoreUnusedDeps: true, strictImports: false })
    );
    expect(at({ ignoreUnusedDeps: true })).toBe(
      at({ ignoreUnusedDeps: true, strictImports: true })
    );
    expect(at({ ignoreUnusedDeps: false, strictImports: true })).not.toBe(
      at({ ignoreUnusedDeps: true, strictImports: true })
    );
  });

  // A flag present-and-false must not hash like a flag absent: adding a flag to the contract has
  // to invalidate, even when it defaults off.
  it('distinguishes an explicitly disabled flag from an absent one', () => {
    const base = { react: ext('18') };
    expect(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0', {
        integrityHashes: false,
      })
    ).not.toBe(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0', {}));
  });

  // These six reach remoteEntry.json via buildResult, and a cache hit replays the recorded
  // shared records verbatim — so each has to invalidate or the runtime gets stale negotiation
  // metadata.
  describe.each([
    ['requiredVersion', { requiredVersion: '^2.0.0' }, { requiredVersion: '>=2.0.0' }],
    ['singleton', { singleton: true }, { singleton: false }],
    ['strictVersion', { strictVersion: true }, { strictVersion: false }],
    ['shareScope', { shareScope: 'a' }, { shareScope: 'b' }],
    ['pool', { pool: 'critical' }, { pool: 'lazy' }],
    ['preload', { preload: true as const }, {}],
  ])('shared-info field %s', (_field, left, right) => {
    it('changes the checksum when it changes', () => {
      const at = (over: Partial<SharedEntry>) =>
        getChecksumCore(io, '/ws', { react: { ...ext('18'), ...over } }, DEFAULT_CHUNK_NAMES, '0');

      expect(at(left)).not.toBe(at(right));
    });

    it('is stable when it does not', () => {
      const at = (over: Partial<SharedEntry>) =>
        getChecksumCore(io, '/ws', { react: { ...ext('18'), ...over } }, DEFAULT_CHUNK_NAMES, '0');

      expect(at(left)).toBe(at(left));
    });
  });

  // `singleton: false` and an absent `singleton` mean different things downstream, so they must
  // not collide the way a plain falsy check would make them.
  it('distinguishes an explicitly false shared-info field from an absent one', () => {
    expect(
      getChecksumCore(
        io,
        '/ws',
        { react: { ...ext('18'), singleton: false } },
        DEFAULT_CHUNK_NAMES,
        '0'
      )
    ).not.toBe(getChecksumCore(io, '/ws', { react: ext('18') }, DEFAULT_CHUNK_NAMES, '0'));
  });

  it('is independent of feature-flag key insertion order', () => {
    const base = { react: ext('18') };
    expect(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0', {
        integrityHashes: true,
        ignoreUnusedDeps: false,
      })
    ).toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '1.0.0', {
        ignoreUnusedDeps: false,
        integrityHashes: true,
      })
    );
  });

  it('matches a hand-computed sha256', () => {
    const expected = crypto
      .createHash('sha256')
      .update('deps:react@18:dev=0:builder=2.0.0:features=ignoreUnusedDeps=0,integrityHashes=1')
      .digest('hex');
    expect(
      getChecksumCore(io, '/ws', { react: ext('18') }, DEFAULT_CHUNK_NAMES, '0', '2.0.0', {
        integrityHashes: true,
        ignoreUnusedDeps: false,
      })
    ).toBe(expected);
  });

  // Registry-dep regression guard: an empty content-signal map must not perturb the hash.
  it('is byte-identical whether contentSignals is omitted or empty', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0', {}, {})).toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0')
    );
  });

  it('changes when a content signal is added for a (linked) package', () => {
    const base = { '@scope/lib': ext('1.0.0') };
    expect(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '', {}, { '@scope/lib': '111' })
    ).not.toBe(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0'));
  });

  it('is byte-identical whether resolvedVersions is omitted or empty', () => {
    const base = { react: ext('18') };
    expect(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0', {}, {}, {})).toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0')
    );
  });

  // The bug this guards: with shareAll the declared version is absent from `shared`, so the
  // installed version is the only thing that can distinguish two builds.
  it('changes when the installed version changes and the declared one does not', () => {
    const base = { react: ext() };
    expect(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '', {}, {}, { react: '18.0.0' })
    ).not.toBe(
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '', {}, {}, { react: '18.0.8' })
    );
  });

  // One slot, but a distinct sigil per source: a key that goes from unresolvable-with-a-declared
  // range to actually installed at that same string must still invalidate.
  it('distinguishes a declared version from the same string as an installed one', () => {
    expect(getChecksumCore(io, '/ws', { react: ext('18.0.0') }, DEFAULT_CHUNK_NAMES, '0')).not.toBe(
      getChecksumCore(
        io,
        '/ws',
        { react: ext() },
        DEFAULT_CHUNK_NAMES,
        '0',
        '',
        {},
        {},
        { react: '18.0.0' }
      )
    );
  });

  // A configured packageInfo replaces resolution, so a pinned version cannot tell two entry points
  // apart: switching a locale from .js to .mjs at the same version used to replay the old bundle.
  it('changes with a configured packageInfo entry point at an unchanged version', () => {
    const withEntry = (entryPoint: string) => ({
      react: { ...ext('18'), packageInfo: { entryPoint, version: '18.0.0', esm: true } },
    });
    expect(
      getChecksumCore(io, '/ws', withEntry('locales/nl.js'), DEFAULT_CHUNK_NAMES, '0')
    ).not.toBe(getChecksumCore(io, '/ws', withEntry('locales/nl.mjs'), DEFAULT_CHUNK_NAMES, '0'));
    expect(
      getChecksumCore(io, '/ws', withEntry('locales/nl.js'), DEFAULT_CHUNK_NAMES, '0')
    ).not.toBe(getChecksumCore(io, '/ws', { react: ext('18') }, DEFAULT_CHUNK_NAMES, '0'));
  });

  // packageInfoState is unchanged: a custom entry reaches it as the packageInfo normalize builds.
  it('changes with the esm flag of a custom entry', () => {
    const custom = (esm: boolean) => {
      const memory = createMemoryIo().setFile('/ws/package.json', '{}');
      const custom = { 'my-lib': { entryPoint: 'vendor/my-lib.js', version: '1.0.0', esm } };
      const shared = resolveSharedConfig(
        { io: memory, repo: createPackageJsonRepository(memory) },
        { shared: { custom }, chunks: true },
        '/ws',
        []
      );
      return sharedEntries(shared);
    };

    expect(getChecksumCore(io, '/ws', custom(true), DEFAULT_CHUNK_NAMES, '0')).not.toBe(
      getChecksumCore(io, '/ws', custom(false), DEFAULT_CHUNK_NAMES, '0')
    );
  });

  describe('adapter key', () => {
    const base = { react: ext('18') };
    const withKey = (key?: Parameters<typeof getChecksumCore>[9]) =>
      getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0', {}, {}, {}, key);

    // Adapters that do not declare a key must keep hitting caches written before it existed.
    it('is byte-identical to the pre-adapter-key checksum when omitted', () => {
      expect(withKey()).toBe(getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0'));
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
        DEFAULT_CHUNK_NAMES,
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
        getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0')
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
        DEFAULT_CHUNK_NAMES,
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
        getChecksumCore(io, '/ws', base, DEFAULT_CHUNK_NAMES, '0', '2.0.0')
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
      DEFAULT_CHUNK_NAMES,
      '0',
      '',
      {},
      { '@scope/lib': '111' }
    );
    const b = getChecksumCore(
      io,
      '/ws',
      base,
      DEFAULT_CHUNK_NAMES,
      '0',
      '',
      {},
      { '@scope/lib': '222' }
    );
    const aAgain = getChecksumCore(
      io,
      '/ws',
      base,
      DEFAULT_CHUNK_NAMES,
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
    const shared = sharedEntries(
      clustered({
        foo: {
          singleton: true,
          strictVersion: true,
          requiredVersion: '^2.0.0',
          version: '2.0.0',
          platform: 'browser',
          build: 'default',
          pool: 'core',
          packageJson: '/ws/node_modules/foo/package.json',
        },
      })
    );
    const config: NormalizedFederationConfig = {
      name: 'app',
      exposes: {},
      shared: clustered(shared),
      sharedMappings: {},
      chunks: true,
      externals: ['host-sdk'],
      chunkNames: { importPrefix: '@nf-internal', filePrefix: 'chunk-' },
      features: {
        ignoreUnusedDeps: true,
        integrityHashes: false,
        strictImports: false,
      },
    };
    const bareImports = ['foo', 'rxjs', 'host-sdk'];

    await bundleSharedCore(
      { io: mem, repo: createPackageJsonRepository(mem), adapter },
      shared,
      config,
      {
        workspaceRoot: '/ws',
        outputPath: 'dist',
        federationConfig: 'federation.config.js',
        dev: false,
        federationCache: { shared: [], cachePath: '/cache' },
        entryPoints: [],
      },
      bareImports,
      { platform: 'browser', bundleName: 'browser-shared', chunks: true }
    );

    const stored = JSON.parse(mem.readText('/cache/browser-shared.meta.json')).checksum;
    expect(
      getChecksumCore(
        mem,
        '/ws',
        shared,
        config.chunkNames,
        '0',
        '9.9.9',
        config.features,
        {},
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
      { shared: declared, chunks: true },
      root,
      []
    );
    expect(Object.keys(shared).sort()).toEqual(['bar', 'foo', 'legacy']);

    const config: NormalizedFederationConfig = {
      name: 'app',
      exposes: { './Cmp': { file: path.join(root, 'src/cmp.ts') } },
      shared,
      sharedMappings: mappingsAt(root),
      chunks: true,
      externals: [],
      chunkNames: DEFAULT_CHUNK_NAMES,
      features: {
        ignoreUnusedDeps: true,
        integrityHashes: false,
        strictImports: false,
      },
    };
    const cachePath = path.join(root, 'cache');
    const result = await bundleSharedCore(
      { io: mem, repo, adapter: createFakeBuildAdapter({ io: mem }) },
      sharedEntries(shared),
      config,
      {
        workspaceRoot: root,
        outputPath: 'dist',
        federationConfig: 'federation.config.js',
        dev,
        federationCache: { shared: [], cachePath },
        entryPoints: [],
      },
      Object.keys(sharedEntries(shared)),
      { platform: 'browser', bundleName: 'browser-shared', chunks: true }
    );
    const checksum = JSON.parse(
      mem.readText(path.join(cachePath, `browser-shared${dev ? '-dev' : ''}.meta.json`))
    ).checksum;
    return { checksum, files: result.shared.map(info => info.outFileName) };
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
    expect(cacheEntryCore(createMemoryIo(), '/cache', 'browser-shared').dir).toBe(
      path.join('/cache', 'browser-shared')
    );
    expect(cacheEntryCore(createMemoryIo(), '/cache', 'browser-shared', true).dir).toBe(
      path.join('/cache', 'browser-shared-dev')
    );
  });

  it('round-trips metadata via persist/getMetadata', () => {
    const io = createMemoryIo();
    const entry = cacheEntryCore(io, '/cache', 'x');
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
    const host = cacheEntryCore(io, '/cache/app', 'browser-shared');
    const remote = cacheEntryCore(io, '/cache/app', 'browser-shared');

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
      .setFile('/cache/shared-dev.meta.json', '{}')
      .setFile('/cache/shared-dev/a.js', 'A')
      .setFile('/cache/foo.ABC.js', 'F');

    prepareCacheCore(io, '/cache', '4.8.0');

    const files = io.files().filter(f => f.startsWith(path.resolve('/cache')));
    expect(files.sort()).toEqual(
      ['/cache/.nf-cache.json', '/cache/foo.ABC.js'].map(f => path.resolve(f).replace(/\\/g, '/'))
    );
    expect(stamp(io)).toEqual({ layout: 4, version: '4.8.0' });
  });

  // A misdirected cachePath ('.' with project 'src') must not delete the folder it lands on.
  it('leaves a folder without a stamp intact when it holds no cache entries', () => {
    const io = createMemoryIo().setFile('/cache/main.ts', 'M').setFile('/cache/app/app.ts', 'A');

    prepareCacheCore(io, '/cache', '4.8.0');

    expect(io.isFile('/cache/main.ts')).toBe(true);
    expect(io.isFile('/cache/app/app.ts')).toBe(true);
    expect(stamp(io)).toEqual({ layout: 4, version: '4.8.0' });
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

  // Layout 2 metadata carries per-bundle chunk lists and record bundle names, which no build reads.
  it('purges the cache when the layout changed under the same minor', () => {
    const io = createMemoryIo()
      .setFile('/cache/.nf-cache.json', JSON.stringify({ layout: 2, version: '4.8.0' }))
      .setFile('/cache/x/a.js', 'A');

    prepareCacheCore(io, '/cache', '4.8.0');

    expect(io.isFile('/cache/x/a.js')).toBe(false);
  });

  it('purges the cache when the stamp cannot be parsed', () => {
    const io = createMemoryIo()
      .setFile('/cache/.nf-cache.json', 'not json')
      .setFile('/cache/x/a.js', 'A');

    prepareCacheCore(io, '/cache', '4.8.0');

    expect(io.isFile('/cache/x/a.js')).toBe(false);
  });
});
