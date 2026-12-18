import { describe, expect, it } from 'vitest';
import { assembleFederationInfo } from './assemble-federation-info.js';
import { prepareSkipList } from '../../config/default-skip-list.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';

const config = (
  overrides: Partial<NormalizedFederationConfig> = {}
): NormalizedFederationConfig => ({
  $type: 'classic',
  name: 'app',
  exposes: {},
  shared: {},
  sharedMappings: {},
  sharedMappingsConfig: {},
  skip: prepareSkipList([]),
  chunks: false,
  externals: [],
  features: {
    mappingVersion: false,
    ignoreUnusedDeps: false,
    denseChunking: false,
    denseExternals: false,
    integrityHashes: false,
    synthesizeCjsExports: true,
    strictImports: false,
  },
  ...overrides,
});

const fedOptions = {
  workspaceRoot: '/ws',
  outputPath: 'dist',
  dev: false,
  federationCache: { externals: [], bundlerCache: undefined, cachePath: '/cache' },
} as unknown as NormalizedFederationOptions;

const artifactInfo = { mappings: [], exposes: [] };

describe('assembleFederationInfo', () => {
  it('carries the configured version into the federation info', () => {
    const info = assembleFederationInfo(config({ version: '1.2.3' }), fedOptions, artifactInfo);
    expect(info.version).toBe('1.2.3');
  });

  it('leaves version out when none is configured', () => {
    const info = assembleFederationInfo(config(), fedOptions, artifactInfo);
    expect(info).not.toHaveProperty('version');
  });
});
