import { afterEach, describe, expect, it, vi } from 'vitest';
import { dropMappedShared } from './drop-mapped-shared.js';
import { logger } from '../utils/logger.js';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { NormalizedExternalConfig } from '../domain/config/external-config.contract.js';

const external: NormalizedExternalConfig = {
  singleton: true,
  strictVersion: true,
  requiredVersion: '^1.0.0',
  chunks: true,
  platform: 'browser',
  build: 'default',
};

const config = (shared: string[], mapped: string[]) =>
  ({
    shared: Object.fromEntries(shared.map(key => [key, external])),
    sharedMappings: Object.fromEntries(mapped.map(name => [`/ws/libs/${name}/index.ts`, name])),
  }) as unknown as NormalizedFederationConfig;

describe('dropMappedShared', () => {
  afterEach(() => vi.restoreAllMocks());

  it('drops a shared key that is a published mapping name, with one warning for all', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const input = config(['@org/a', '@org/b', 'vendor'], ['@org/a', '@org/b']);

    const result = dropMappedShared(input);

    expect(Object.keys(result.shared)).toEqual(['vendor']);
    expect(result.sharedMappings).toBe(input.sharedMappings);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "Shared externals '@org/a', '@org/b' are also shared mappings, so they are published only as mappings. Remove them from shared (fromPackageJson(...).skip(['@org/a', '@org/b'])) to silence this."
    );
  });

  it('compares exact names only: a subpath or a name sharing a prefix stays shared', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const input = config(['@org/a/sub', '@org/ab'], ['@org/a']);

    expect(dropMappedShared(input)).toBe(input);
    expect(warn).not.toHaveBeenCalled();
  });
});
