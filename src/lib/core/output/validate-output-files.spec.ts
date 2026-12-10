import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import type { DenseSharedInfo, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { logger } from '../../utils/logger.js';
import { validateOutputFilesCore } from './validate-output-files.js';

const OUT = path.resolve('/ws/dist');
const out = (file: string) => path.join(OUT, file);

const browser = (...fileNames: string[]): OutputFile[] =>
  fileNames.map(fileName => ({ fileName, platform: 'browser' }));

function shared(packageName: string, entries: Record<string, string>): DenseSharedInfo {
  return {
    singleton: true,
    strictVersion: true,
    requiredVersion: '^1.0.0',
    version: '1.0.0',
    packageName,
    entries,
  };
}

// Every way remoteEntry.json can name a file: an expose, the entries of a shared or mapping record,
// and the chunk maps of both kinds of owner.
const INFO: DenseFederationInfo = {
  name: 'mfe',
  exposes: [
    {
      key: './Comp',
      outFileName: 'Comp.js',
      chunks: { '@nf-internal/chunk-A': { file: 'chunk-A.js', initial: true } },
    },
  ],
  shared: [
    {
      ...shared('rxjs', { rxjs: 'rxjs.js' }),
      chunks: { '@nf-internal/chunk-B': { file: 'chunk-B.js' } },
    },
    shared('@angular/core', {
      '@angular/core': 'core.js',
      '@angular/core/rxjs-interop': 'interop.js',
    }),
  ],
};

describe('validateOutputFilesCore', () => {
  afterEach(() => vi.restoreAllMocks());

  it('passes when every output file is in the output folder', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo().setFile(out('Comp.js'), '').setFile(out('Comp.js.map'), '');

    validateOutputFilesCore(io, OUT, INFO, browser('Comp.js', 'Comp.js.map'));

    expect(warn).not.toHaveBeenCalled();
  });

  // The host would load a remote whose import map points at nothing: a white screen at runtime.
  it.each(['Comp.js', 'rxjs.js', 'interop.js', 'chunk-A.js', 'chunk-B.js'])(
    'throws for a missing file remoteEntry.json names (%s)',
    fileName => {
      expect(() => validateOutputFilesCore(createMemoryIo(), OUT, INFO, browser(fileName))).toThrow(
        `remoteEntry.json names '${fileName}', missing from '${OUT}': written into a subfolder, ` +
          'or deleted after it was written (e.g. by a bundle that empties the output folder).'
      );
    }
  );

  // A source map or stylesheet nothing loads by name: in 4.x a warning (core#181), now an output
  // contract break like any other.
  it('throws, listing every missing file, when remoteEntry.json names none of them', () => {
    const io = createMemoryIo().setFile(out('Comp.js'), '');

    expect(() =>
      validateOutputFilesCore(io, OUT, INFO, browser('Comp.js', 'Comp.js.map', 'Comp.css'))
    ).toThrow(
      `NFBuildAdapter.build reported 'Comp.js.map', 'Comp.css', missing from '${OUT}': written ` +
        'into a subfolder, or deleted after it was written (e.g. by a bundle that empties the ' +
        'output folder).'
    );
  });

  // Core knows a file by its base name in the output folder only.
  it('counts a file written into a subfolder as missing', () => {
    const io = createMemoryIo().setFile(out('assets/chunk-A.js'), '');

    expect(() => validateOutputFilesCore(io, OUT, INFO, browser('chunk-A.js'))).toThrow(
      /names 'chunk-A\.js', missing from/
    );
  });
});
