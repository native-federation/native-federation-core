import { describe, expect, it, vi } from 'vitest';
import type { NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import { getBuildAdapter, setBuildAdapter } from './build-adapter.js';

const keyless = { setup: vi.fn(), build: vi.fn(), dispose: vi.fn() } as unknown as NFBuildAdapter;

// The step-by-step path (setBuildAdapter, normalize, buildForFederation) skips init, so the
// registry itself checks the key; otherwise the shared cache would key by core's inputs alone.
describe('setBuildAdapter', () => {
  it('throws, naming sharedCacheKey, and keeps the previous adapter, when neither key is set', () => {
    const previous = { ...keyless, sharedCacheKey: { adapter: 'previous' } };
    setBuildAdapter(previous);

    expect(() => setBuildAdapter(keyless)).toThrow(
      'The build adapter must implement sharedCacheKey.'
    );
    expect(getBuildAdapter()).toBe(previous);
  });

  it('registers an adapter with only the deprecated externalsCacheKey', () => {
    const legacy = { ...keyless, externalsCacheKey: { adapter: 'legacy' } };
    setBuildAdapter(legacy);
    expect(getBuildAdapter()).toBe(legacy);
  });
});
