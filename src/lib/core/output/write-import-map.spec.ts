import { describe, expect, it } from 'vitest';
import { writeImportMapCore } from './write-import-map.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { CHUNK_PREFIX, toChunkImport } from '../../domain/core/chunk.js';
import type { SharedInfo } from '../../domain/core/federation-info.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';

const opts = (): NFAdapterOptions =>
  ({ workspaceRoot: '/ws', outputPath: 'dist' }) as NFAdapterOptions;

const shared = (packageName: string, outFileName: string): SharedInfo =>
  ({ packageName, outFileName }) as SharedInfo;

const readMap = (io: ReturnType<typeof createMemoryIo>) =>
  JSON.parse(io.readText('/ws/dist/importmap.json'));

describe('writeImportMapCore', () => {
  it('maps each external package name to its output file', () => {
    const io = createMemoryIo();
    writeImportMapCore(
      io,
      { externals: [shared('react', 'react.js')] },
      opts(),
      undefined,
      CHUNK_PREFIX
    );
    expect(readMap(io)).toEqual({ imports: { react: 'react.js' } });
  });

  it('adds chunk entries keyed by their chunk import specifier', () => {
    const io = createMemoryIo();
    writeImportMapCore(
      io,
      { externals: [], chunks: ['chunk-a.js'] },
      opts(),
      undefined,
      CHUNK_PREFIX
    );
    expect(readMap(io).imports).toEqual({ [toChunkImport('chunk-a.js')]: 'chunk-a.js' });
  });

  it('includes integrity only for referenced urls', () => {
    const io = createMemoryIo();
    writeImportMapCore(
      io,
      { externals: [shared('react', 'react.js')] },
      opts(),
      { 'react.js': 'sha384-abc', 'unused.js': 'sha384-xyz' },
      CHUNK_PREFIX
    );
    expect(readMap(io).integrity).toEqual({ 'react.js': 'sha384-abc' });
  });

  it('omits the integrity field when nothing matches', () => {
    const io = createMemoryIo();
    writeImportMapCore(
      io,
      { externals: [shared('react', 'react.js')] },
      opts(),
      { 'other.js': 'sha384-abc' },
      CHUNK_PREFIX
    );
    expect(readMap(io)).not.toHaveProperty('integrity');
  });

  it('writes importmap.json under workspaceRoot/outputPath', () => {
    const io = createMemoryIo();
    writeImportMapCore(io, { externals: [] }, opts(), undefined, CHUNK_PREFIX);
    expect(io.isFile('/ws/dist/importmap.json')).toBe(true);
  });

  it('does not nest an absolute outputPath under workspaceRoot', () => {
    const io = createMemoryIo();
    writeImportMapCore(
      io,
      { externals: [] },
      {
        workspaceRoot: '/ws',
        outputPath: '/out/dist',
      } as NFAdapterOptions,
      undefined,
      CHUNK_PREFIX
    );
    expect(io.isFile('/out/dist/importmap.json')).toBe(true);
  });
});
