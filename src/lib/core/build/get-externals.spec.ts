import { describe, expect, it } from 'vitest';
import { getExternals } from './get-externals.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

describe('getExternals', () => {
  // A mapping is external under its specifier, never as its entry object or file.
  it('lists shared packages, mapping specifiers and externals', () => {
    const config = {
      shared: { rxjs: {} },
      sharedMappings: mappingPackages({ '@org/ui': '/ws/libs/ui/index.ts' }),
      externals: ['host-sdk'],
    } as unknown as NormalizedFederationConfig;

    expect(getExternals(config)).toEqual(['rxjs', '@org/ui', 'host-sdk']);
  });
});
