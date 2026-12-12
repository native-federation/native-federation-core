import { describe, expect, it } from 'vitest';
import { writeImportMapCore } from './write-import-map.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';

const opts = (): NFAdapterOptions =>
  ({ workspaceRoot: '/ws', outputPath: 'dist' }) as NFAdapterOptions;

const readMap = (io: ReturnType<typeof createMemoryIo>) =>
  JSON.parse(io.readText('/ws/dist/importmap.json'));

describe('writeImportMapCore', () => {
  it('writes the imports it is given', () => {
    const io = createMemoryIo();
    writeImportMapCore(io, { react: 'react.js' }, opts(), undefined);
    expect(readMap(io)).toEqual({ imports: { react: './react.js' } });
  });

  // core#310: a host can load another remote's importmap.json and keep its urls on that remote.
  it('leaves an url that already starts with ./ as it is', () => {
    const io = createMemoryIo();
    writeImportMapCore(io, { react: './react.js' }, opts(), undefined);
    expect(readMap(io).imports).toEqual({ react: './react.js' });
  });

  it('includes integrity only for referenced urls', () => {
    const io = createMemoryIo();
    writeImportMapCore(io, { react: 'react.js' }, opts(), {
      'react.js': 'sha384-abc',
      'unused.js': 'sha384-xyz',
    });
    expect(readMap(io).integrity).toEqual({ './react.js': 'sha384-abc' });
  });

  it('omits the integrity field when nothing matches', () => {
    const io = createMemoryIo();
    writeImportMapCore(io, { react: 'react.js' }, opts(), { 'other.js': 'sha384-abc' });
    expect(readMap(io)).not.toHaveProperty('integrity');
  });

  it('writes importmap.json under workspaceRoot/outputPath', () => {
    const io = createMemoryIo();
    writeImportMapCore(io, {}, opts(), undefined);
    expect(io.isFile('/ws/dist/importmap.json')).toBe(true);
  });

  it('does not nest an absolute outputPath under workspaceRoot', () => {
    const io = createMemoryIo();
    writeImportMapCore(
      io,
      {},
      { workspaceRoot: '/ws', outputPath: '/out/dist' } as NFAdapterOptions,
      undefined
    );
    expect(io.isFile('/out/dist/importmap.json')).toBe(true);
  });
});
