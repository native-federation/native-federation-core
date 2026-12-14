import { describe, expect, it } from 'vitest';
import { writeFederationInfoCore } from './write-federation-info.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import type { FederationInfo } from '../../domain/core/federation-info.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';

const info = (): FederationInfo => ({
  name: 'remote',
  chunkImportPrefix: '@nf-internal',
  shared: [],
  exposes: [],
});

const opts = (): NFAdapterOptions =>
  ({ workspaceRoot: '/ws', outputPath: 'dist' }) as NFAdapterOptions;

describe('writeFederationInfoCore', () => {
  it('writes remoteEntry.json under workspaceRoot/outputPath', () => {
    const io = createMemoryIo();
    writeFederationInfoCore(io, info(), opts());
    expect(io.isFile('/ws/dist/remoteEntry.json')).toBe(true);
  });

  it('does not nest an absolute outputPath under workspaceRoot', () => {
    const io = createMemoryIo();
    writeFederationInfoCore(io, info(), {
      workspaceRoot: '/ws',
      outputPath: '/out/dist',
    } as NFAdapterOptions);
    expect(io.isFile('/out/dist/remoteEntry.json')).toBe(true);
  });

  it('serialises the federation info as pretty JSON', () => {
    const io = createMemoryIo();
    const federationInfo = info();
    writeFederationInfoCore(io, federationInfo, opts());
    const written = io.readText('/ws/dist/remoteEntry.json');
    expect(JSON.parse(written)).toEqual({ $version: 'v5', ...federationInfo });
    expect(written).toContain('\n  '); // 2-space indentation
  });

  it('adds a $version of v5 to the remoteEntry', () => {
    const io = createMemoryIo();
    writeFederationInfoCore(io, info(), opts());
    const written = io.readText('/ws/dist/remoteEntry.json');
    expect(JSON.parse(written).$version).toBe('v5');
  });
});
