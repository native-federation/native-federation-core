import { describe, expect, it, vi } from 'vitest';
import type { NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import { getBuildAdapter, setBuildAdapter } from './build-adapter.js';

const keyless = { setup: vi.fn(), build: vi.fn(), dispose: vi.fn() } as unknown as NFBuildAdapter;

// The step-by-step path (setBuildAdapter, normalize, buildForFederation) skips init, so the
// registry itself checks the key. A JS adapter built for the old contract still sets
// externalsCacheKey and reads the removed NFBundleOptions.external, so it must not register.
describe('setBuildAdapter', () => {
  it('registers an adapter with sharedCacheKey', () => {
    const current = { ...keyless, sharedCacheKey: { adapter: 'current' } };
    setBuildAdapter(current);
    expect(getBuildAdapter()).toBe(current);
  });

  it('throws, naming the rename, when the adapter only sets externalsCacheKey', () => {
    const legacy = { ...keyless, externalsCacheKey: { adapter: 'legacy' } };
    expect(() => setBuildAdapter(legacy)).toThrow(
      'The build adapter implements externalsCacheKey, which was renamed to sharedCacheKey: ' +
        'update the adapter to a version built for this core.'
    );
  });

  it('throws, naming sharedCacheKey, when neither key is set', () => {
    expect(() => setBuildAdapter(keyless)).toThrow(
      'The build adapter must implement sharedCacheKey.'
    );
  });

  it('keeps the previous adapter when it rejects one', () => {
    const previous = { ...keyless, sharedCacheKey: { adapter: 'previous' } };
    setBuildAdapter(previous);

    const legacy = { ...keyless, externalsCacheKey: { adapter: 'legacy' } };

    expect(() => setBuildAdapter(keyless)).toThrow();
    expect(() => setBuildAdapter(legacy)).toThrow();
    expect(getBuildAdapter()).toBe(previous);
  });
});
