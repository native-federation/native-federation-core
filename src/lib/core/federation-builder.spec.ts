import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { NFBuildAdapter, SharedCacheKey } from '../domain/core/build-adapter.contract.js';
import type { NFAdapterOptions } from '../domain/core/federation-options.contract.js';
import { createFederationCache } from './cache/federation-cache.js';
import type { FederationBuilder } from './federation-builder.js';

// The builder is the only stateful entry point; normalize and the build itself are mocked so the
// getter is tested against the cache shape a real build leaves behind.
vi.mock('./normalize-options.js', () => ({
  normalizeFederationOptions: vi.fn(async () => ({
    config: { shared: {}, sharedMappings: {}, externals: [] },
    options: {},
    federationCache: createFederationCache('/cache'),
  })),
}));
vi.mock('./build/build-for-federation.js', () => ({
  buildForFederation: vi.fn(async (_config, fedOptions) => {
    fedOptions.federationCache.sharedFiles = {
      'vendor-bundle': [{ fileName: 'react.js', platform: 'browser' }],
    };
    fedOptions.federationCache.builtBundles = {
      'mapping-or-exposed': {
        inputs: [],
        files: [{ fileName: 'Component.js', platform: 'browser' }],
        decisions: {},
      },
    };
    return { name: 'mfe1', exposes: [], shared: [] };
  }),
}));
vi.mock('./build/rebuild-for-federation.js', () => ({
  rebuildForFederation: vi.fn(async () => ({ name: 'mfe1', exposes: [], shared: [] })),
}));

const adapter = {
  sharedCacheKey: { adapter: 'fake' },
  setup: vi.fn(),
  build: vi.fn(),
  dispose: vi.fn(),
} as unknown as NFBuildAdapter;

const init = async () => {
  const { federationBuilder } = await import('./federation-builder.js');
  return federationBuilder.init({ options: {} as NFAdapterOptions, adapter });
};

describe('fb.outputFiles (core#177)', () => {
  beforeEach(() => vi.resetModules());

  it('is empty before the first build', async () => {
    expect((await init()).outputFiles).toEqual([]);
  });

  it('lists the shared and the mapping/exposed files after a build', async () => {
    const fb = await init();
    await fb.build();

    expect(fb.outputFiles).toEqual([
      { fileName: 'react.js', platform: 'browser' },
      { fileName: 'Component.js', platform: 'browser' },
    ]);
  });
});

describe('fb.build', () => {
  beforeEach(() => vi.resetModules());

  it('passes the signal to the full build', async () => {
    const { buildForFederation } = await import('./build/build-for-federation.js');
    const { signal } = new AbortController();

    await (await init()).build({ signal });

    expect(vi.mocked(buildForFederation).mock.lastCall![3]).toBe(signal);
  });

  it('publishes the info of the latest build, a rebuild included', async () => {
    const { rebuildForFederation } = await import('./build/rebuild-for-federation.js');
    const rebuilt = { $version: 'v5' as const, name: 'rebuilt', exposes: [], shared: [] };
    vi.mocked(rebuildForFederation).mockResolvedValueOnce(rebuilt);

    const fb = await init();
    await fb.build();
    expect(fb.federationInfo.name).toBe('mfe1');
    await fb.build({ modifiedFiles: [] });

    expect(fb.federationInfo).toBe(rebuilt);
  });
});

// The adapter's builder feeds these to syncNfFileWatcher.
describe('fb.inputs', () => {
  beforeEach(() => vi.resetModules());

  it('is empty before the first build', async () => {
    expect((await init()).inputs).toEqual([]);
  });
});

describe('federationBuilder.init', () => {
  beforeEach(() => vi.resetModules());

  // normalize merges the adapter's externals; the real merge is pinned in normalize-options.spec.ts.
  it('passes the options, cacheRoot included, and the adapter to normalize', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    const { normalizeFederationOptions } = await import('./normalize-options.js');
    const options = { cacheRoot: '/supplied' } as NFAdapterOptions;
    const withExternals = { ...adapter, externals: ['dev-client'] };

    await federationBuilder.init({ options, adapter: withExternals });

    expect(normalizeFederationOptions).toHaveBeenLastCalledWith(options, withExternals);
  });

  it('resolves to a builder with config, options and bareImports set', async () => {
    const { normalizeFederationOptions } = await import('./normalize-options.js');

    const fb = await init();

    const normalized = await vi.mocked(normalizeFederationOptions).mock.results.at(-1)!.value;
    expect(fb.config).toBe(normalized.config);
    expect(fb.bareImports).toEqual([]);
    // The cache and the adapter stay core's, at runtime too.
    expect('federationCache' in fb.options).toBe(false);
    expect('adapter' in fb.options).toBe(false);
  });

  it('resolves to a new builder on every call', async () => {
    expect(await init()).not.toBe(await init());
  });

  // Enforced by `pnpm typecheck`: init's return type must emit in the declarations.
  it('is typed to resolve to the builder, whose options hide the cache and the adapter', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    expectTypeOf(federationBuilder.init).returns.resolves.toEqualTypeOf<FederationBuilder>();
    expectTypeOf<FederationBuilder['options']>().not.toHaveProperty('federationCache');
    expectTypeOf<FederationBuilder['options']>().not.toHaveProperty('adapter');
  });

  describe('cache key', () => {
    const { sharedCacheKey: _key, ...keyless } = adapter;

    it('accepts an adapter with sharedCacheKey', async () => {
      const { federationBuilder } = await import('./federation-builder.js');
      await expect(
        federationBuilder.init({ options: {} as NFAdapterOptions, adapter })
      ).resolves.toHaveProperty('build');
    });

    it('throws, naming the rename, when the adapter only sets externalsCacheKey', async () => {
      const { federationBuilder } = await import('./federation-builder.js');
      const legacy = {
        ...keyless,
        externalsCacheKey: { adapter: 'fake' },
      } as unknown as NFBuildAdapter;
      await expect(
        federationBuilder.init({ options: {} as NFAdapterOptions, adapter: legacy })
      ).rejects.toThrow('which was renamed to sharedCacheKey');
    });

    it('throws, naming sharedCacheKey, when the adapter sets neither', async () => {
      const { federationBuilder } = await import('./federation-builder.js');
      const { normalizeFederationOptions } = await import('./normalize-options.js');
      vi.mocked(normalizeFederationOptions).mockClear();

      await expect(
        federationBuilder.init({
          options: {} as NFAdapterOptions,
          adapter: keyless as unknown as NFBuildAdapter,
        })
      ).rejects.toThrow('The build adapter must implement sharedCacheKey.');
      expect(normalizeFederationOptions).not.toHaveBeenCalled();
    });

    // An adapter type may extend it as an interface.
    it('lets an adapter type extend NFBuildAdapter as an interface', () => {
      interface ExtendedAdapter extends NFBuildAdapter {
        readonly sharedCacheKey: SharedCacheKey;
        readonly extra: string;
      }
      expectTypeOf<ExtendedAdapter>().toExtend<NFBuildAdapter>();
    });
  });
});

// Each init returns a builder whose first build is a full build on the cache that init normalized.
describe('a builder from a second init', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('runs a full build on its own cache', async () => {
    const { normalizeFederationOptions } = await import('./normalize-options.js');
    const { buildForFederation } = await import('./build/build-for-federation.js');
    const { rebuildForFederation } = await import('./build/rebuild-for-federation.js');

    const first = await init();
    await first.build();
    await first.build({ modifiedFiles: ['/ws/src/a.ts'] });
    const second = await init();
    await second.build();

    expect(buildForFederation).toHaveBeenCalledTimes(2);
    expect(rebuildForFederation).toHaveBeenCalledTimes(1);
    const normalized = await vi.mocked(normalizeFederationOptions).mock.results[1]!.value;
    expect(vi.mocked(buildForFederation).mock.calls[1]![1].federationCache).toBe(
      normalized.federationCache
    );
  });
});
