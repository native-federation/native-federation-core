import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import type { OutputFile } from '../../domain/core/federation-info.contract.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { logger } from '../../utils/logger.js';
import { validateOutputFilesCore } from './validate-output-files.js';

const OUT = path.resolve('/ws/dist');
const out = (file: string) => path.join(OUT, file);

const browser = (...fileNames: string[]): OutputFile[] =>
  fileNames.map(fileName => ({ fileName, platform: 'browser' }));

describe('validateOutputFilesCore', () => {
  afterEach(() => vi.restoreAllMocks());

  it('passes when every output file is in the output folder', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo().setFile(out('Comp.js'), '').setFile(out('Comp.js.map'), '');

    validateOutputFilesCore(io, OUT, browser('Comp.js', 'Comp.js.map'));

    expect(warn).not.toHaveBeenCalled();
  });

  // The host would load a remote whose import map points at nothing: a white screen at runtime. A
  // source map or stylesheet, which nothing loads by name, breaks the output contract just the same.
  it('throws, listing every missing file', () => {
    const io = createMemoryIo().setFile(out('Comp.js'), '');

    expect(() =>
      validateOutputFilesCore(io, OUT, browser('Comp.js', 'rxjs.js', 'chunk-A.js', 'Comp.js.map'))
    ).toThrow(
      `NFBuildAdapter.build reported 'rxjs.js', 'chunk-A.js', 'Comp.js.map', missing from ` +
        `'${OUT}': written into a subfolder, or deleted after it was written (e.g. by a bundle ` +
        'that empties the output folder).'
    );
  });

  // Core knows a file by its base name in the output folder only.
  it('counts a file written into a subfolder as missing', () => {
    const io = createMemoryIo().setFile(out('assets/chunk-A.js'), '');

    expect(() => validateOutputFilesCore(io, OUT, browser('chunk-A.js'))).toThrow(
      /reported 'chunk-A\.js', missing from/
    );
  });
});
