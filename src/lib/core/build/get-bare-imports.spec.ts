import { describe, expect, it } from 'vitest';
import { getBareImports } from './get-bare-imports.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';

describe('getBareImports', () => {
  // A mapping is kept bare under its specifier, never as its entry object or file.
  it('lists shared packages, mapping specifiers and externals', () => {
    const config = {
      shared: clustered({ rxjs: {}, 'rxjs/operators': {} }),
      sharedMappings: mappingPackages({ '@org/ui': '/ws/libs/ui/index.ts' }),
      externals: ['host-sdk'],
    } as unknown as NormalizedFederationConfig;

    expect(getBareImports(config)).toEqual(['rxjs', 'rxjs/operators', '@org/ui', 'host-sdk']);
  });

  // The name covers the main entry it does not publish, and a package with no entry point at all.
  it('lists a package by name when its main entry is not published', () => {
    const config = {
      shared: {
        ...clustered({ 'p/http': {} }),
        q: { ...clustered({ q: {} })['q']!, entryPoints: {} },
      },
      sharedMappings: {},
      externals: [],
    } as unknown as NormalizedFederationConfig;

    expect(getBareImports(config)).toEqual(['p', 'p/http', 'q']);
  });
});
