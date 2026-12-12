import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';
import { sharedBundleOf } from '../../utils/normalize.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';

// Only the bundling leaf is mocked (it is nodeIo-bound and not port-injected);
// resolveSharedPackageDirs / affectedSharedKeys / cacheEntryCore all run for real
// against the injected memory-io, so this exercises the actual resolution path.
vi.mock('./build-for-federation.js', () => ({
  executeSharedBundlePlans: vi.fn(
    async (_plans, _config, fedOptions: NormalizedFederationOptions) => {
      // Like the real one, it replaces the cached shared entry files rather than adding to them.
      fedOptions.federationCache.sharedEntryFiles = { a: { a: 'a.fresh.js' } };
    }
  ),
}));

const { rebuildAffectedShared } = await import('./rebuild-for-federation.js');
const { withStagedShared } = await import('../cache/federation-cache.js');
const { planSharedBundles } = await import('./shared-bundle-plan.js');
const { executeSharedBundlePlans } = await import('./build-for-federation.js');
const { cacheEntryCore } = await import('../cache/cache-persistence.js');

const A_PACKAGE_JSON = '/ws/node_modules/a/package.json';

function config(): NormalizedFederationConfig {
  return {
    name: 'app',
    chunks: false,
    platform: 'browser',
    shared: clustered({
      a: { build: 'package', chunks: false, packageJson: A_PACKAGE_JSON },
    }),
    features: {},
  } as unknown as NormalizedFederationConfig;
}

function fedOptions(sharedEntryFiles: PackageFiles): NormalizedFederationOptions {
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    dev: true,
    federationCache: { sharedEntryFiles, cachePath: '/cache' },
  } as NormalizedFederationOptions;
}

// Symlinked (npm-linked) shared package `a` → dev checkout at /dev/a.
const linkedIo = () => createMemoryIo().setSymlink('/ws/node_modules/a', '/dev/a').setDir('/cache');

describe('rebuildAffectedShared — port-injected resolution + invalidation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('re-bundles when a modified file resolves under a symlinked shared package', async () => {
    const fed = fedOptions({ a: { a: 'a.stale.js' } });

    await rebuildAffectedShared(config(), fed, ['a'], ['/dev/a/src/x.ts'], undefined, linkedIo());

    expect(executeSharedBundlePlans).toHaveBeenCalledOnce();
    expect(fed.federationCache.sharedEntryFiles).toEqual({ a: { a: 'a.fresh.js' } });
  });

  it('reuses the cached shared entry files when the modified file is outside every shared dir', async () => {
    const cached = { a: { a: 'a.cached.js' } };
    const fed = fedOptions(cached);
    fed.federationCache.adapterData = { 'vendor-bundle': ['a'] };

    await rebuildAffectedShared(config(), fed, ['a'], ['/unrelated/x.ts'], undefined, linkedIo());

    expect(executeSharedBundlePlans).not.toHaveBeenCalled();
    expect(fed.federationCache.sharedEntryFiles).toEqual(cached);
    // The adapter reads it after every rebuild, and nothing re-ran to provide it again.
    expect(fed.federationCache.adapterData).toEqual({ 'vendor-bundle': ['a'] });
  });

  // A pool bundle builds every member at once, so a change to one member invalidates all of them.
  it('clears the whole pool bundle when one member changes', async () => {
    const pooled = { build: 'pool', pool: 'p1' } as const;
    const cfg = {
      ...config(),
      shared: clustered({ a: { ...pooled, packageJson: A_PACKAGE_JSON }, b: pooled }),
    };
    const io = linkedIo();
    const entry = cacheEntryCore(
      io,
      '/cache',
      sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser'),
      true
    );
    io.setFile(`${entry.dir}/b.js`, 'cached');

    await rebuildAffectedShared(
      cfg,
      fedOptions({}),
      ['a', 'b'],
      ['/dev/a/src/x.ts'],
      undefined,
      io
    );

    expect(io.exists(`${entry.dir}/b.js`)).toBe(false);
    const [plan] = vi.mocked(executeSharedBundlePlans).mock.calls[0]![0];
    expect([plan!.bundleName, Object.keys(plan!.packages)]).toEqual([
      sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser'),
      ['a', 'b'],
    ]);
  });

  it('is a no-op when no files changed', async () => {
    const cached = { a: { a: 'a.cached.js' } };
    const fed = fedOptions(cached);

    await rebuildAffectedShared(config(), fed, ['a'], [], undefined, linkedIo());

    expect(executeSharedBundlePlans).not.toHaveBeenCalled();
    expect(fed.federationCache.sharedEntryFiles).toEqual(cached);
  });

  // The run that failed may have cleared a bundle's disk cache, so a rebuild must not skip it
  // just because the next save touched nothing shared.
  it('re-runs every plan after a run that did not complete, even with no files changed', async () => {
    const fed = fedOptions({});
    await withStagedShared(fed.federationCache, async () => {
      throw new Error('aborted');
    }).catch(() => undefined);

    await rebuildAffectedShared(config(), fed, ['a'], [], undefined, linkedIo());

    expect(executeSharedBundlePlans).toHaveBeenCalledOnce();
    expect(vi.mocked(executeSharedBundlePlans).mock.calls[0]![0]).toEqual(
      planSharedBundles(config(), ['a'])
    );
  });

  // A spread copy of the cache keeps its fields but not its identity, so the mark must be a field.
  it('still re-runs every plan when the cache was copied after the failed run', async () => {
    const fed = fedOptions({});
    await withStagedShared(fed.federationCache, async () => {
      throw new Error('aborted');
    }).catch(() => undefined);
    fed.federationCache = { ...fed.federationCache };

    await rebuildAffectedShared(config(), fed, ['a'], [], undefined, linkedIo());

    expect(executeSharedBundlePlans).toHaveBeenCalledOnce();
    expect(vi.mocked(executeSharedBundlePlans).mock.calls[0]![0]).toEqual(
      planSharedBundles(config(), ['a'])
    );
  });
});
