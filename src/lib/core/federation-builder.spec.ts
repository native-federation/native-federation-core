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
    options: { federationCache: createFederationCache('/cache') },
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

describe('federationBuilder.outputFiles (core#177)', () => {
  beforeEach(() => vi.resetModules());

  it('is empty before init', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    expect(federationBuilder.outputFiles).toEqual([]);
  });

  it('lists the shared and the mapping/exposed files after a build', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    await federationBuilder.init({ options: {} as NFAdapterOptions, adapter });
    await federationBuilder.build();

    expect(federationBuilder.outputFiles).toEqual([
      { fileName: 'react.js', platform: 'browser' },
      { fileName: 'Component.js', platform: 'browser' },
    ]);
  });
});

// The adapter's builder feeds these to syncNfFileWatcher.
describe('federationBuilder.inputs', () => {
  beforeEach(() => vi.resetModules());

  it('is empty before init', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    expect(federationBuilder.inputs).toEqual([]);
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

  it('resolves to the builder, with config, options and bareImports set', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    const { normalizeFederationOptions } = await import('./normalize-options.js');

    const fb = await federationBuilder.init({ options: {} as NFAdapterOptions, adapter });

    expect(fb).toBe(federationBuilder);
    const normalized = await vi.mocked(normalizeFederationOptions).mock.results.at(-1)!.value;
    expect(fb.config).toBe(normalized.config);
    expect(fb.options).toBe(normalized.options);
    expect(fb.bareImports).toEqual([]);
  });

  // Enforced by `pnpm typecheck`: init's return type must emit in the declarations.
  it('is typed to resolve to the builder', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    expectTypeOf(federationBuilder).toEqualTypeOf<FederationBuilder>();
    expectTypeOf(federationBuilder.init).returns.resolves.toEqualTypeOf<FederationBuilder>();
    expectTypeOf<FederationBuilder['options']>().not.toHaveProperty('federationCache');
  });

  describe('cache key', () => {
    const { sharedCacheKey: _key, ...keyless } = adapter;

    it('accepts an adapter with sharedCacheKey', async () => {
      const { federationBuilder } = await import('./federation-builder.js');
      await expect(
        federationBuilder.init({ options: {} as NFAdapterOptions, adapter })
      ).resolves.toBe(federationBuilder);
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

    it('keeps the previously registered adapter when normalize fails', async () => {
      const { federationBuilder } = await import('./federation-builder.js');
      const { getBuildAdapter } = await import('./build/build-adapter.js');
      const { normalizeFederationOptions } = await import('./normalize-options.js');
      await federationBuilder.init({ options: {} as NFAdapterOptions, adapter });

      const next = { ...adapter, sharedCacheKey: { adapter: 'next' } };
      vi.mocked(normalizeFederationOptions).mockRejectedValueOnce(new Error('bad config'));
      await expect(
        federationBuilder.init({ options: {} as NFAdapterOptions, adapter: next })
      ).rejects.toThrow('bad config');

      expect(getBuildAdapter()).toBe(adapter);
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

// A second init normalizes into a fresh FederationCache. Rebuilding on it publishes no shared
// packages (nothing is marked modified, so the shared bundles never run) and skips setup(), so a
// fresh adapter fails and the same adapter rebuilds its old context.
describe('federationBuilder after a second init', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('runs a full build on the cache the second init normalized', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    const { normalizeFederationOptions } = await import('./normalize-options.js');
    const { buildForFederation } = await import('./build/build-for-federation.js');
    const { rebuildForFederation } = await import('./build/rebuild-for-federation.js');
    const params = { options: {} as NFAdapterOptions, adapter };

    await federationBuilder.init(params);
    await federationBuilder.build();
    await federationBuilder.build({ modifiedFiles: ['/ws/src/a.ts'] });
    await federationBuilder.init(params);
    await federationBuilder.build();

    expect(buildForFederation).toHaveBeenCalledTimes(2);
    expect(rebuildForFederation).toHaveBeenCalledTimes(1);
    const second = await vi.mocked(normalizeFederationOptions).mock.results[1]!.value;
    expect(vi.mocked(buildForFederation).mock.calls[1]![1].federationCache).toBe(
      second.options.federationCache
    );
  });

  // A dev server that re-inits on a config change can do so while its first build still runs.
  it('runs a full build when init ran during the previous full build', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    const { buildForFederation } = await import('./build/build-for-federation.js');
    const { rebuildForFederation } = await import('./build/rebuild-for-federation.js');
    const params = { options: {} as NFAdapterOptions, adapter };
    let finishFirstBuild!: () => void;
    vi.mocked(buildForFederation).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishFirstBuild = () => resolve({ name: 'mfe1', exposes: [], shared: [] });
        })
    );

    await federationBuilder.init(params);
    const firstBuild = federationBuilder.build();
    await federationBuilder.init(params);
    finishFirstBuild();
    await firstBuild;
    await federationBuilder.build();

    expect(buildForFederation).toHaveBeenCalledTimes(2);
    expect(rebuildForFederation).not.toHaveBeenCalled();
  });
});
