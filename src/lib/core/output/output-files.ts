import * as path from 'path';
import type { OutputFile } from '../../domain/core/federation-info.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { formatList } from '../../utils/format-list.js';

// Adapters write every bundle flat into its output folder, so a file is known by its base name.
export function toOutputFiles(
  files: string[],
  platform: OutputFile['platform'],
  chunks: readonly string[] = []
): OutputFile[] {
  const chunkSet = new Set(chunks.map(chunk => path.basename(chunk)));
  // Two chunks with the same content are one file, reported twice.
  return [...new Set(files.map(file => path.basename(file)))].map(fileName =>
    chunkSet.has(fileName) ? { fileName, platform, chunk: true } : { fileName, platform }
  );
}

// Core reads each file as `<outdir>/<base name>`: one in a subfolder is as missing as one not written.
export function assertWrittenToOutdir(io: FileReaderPort, files: string[], outdir: string): void {
  const missing = files.filter(file => !io.exists(path.join(outdir, path.basename(file))));
  if (missing.length > 0) {
    throw new Error(
      `NFBuildAdapter.build returned ${formatList(missing, 3)}, missing from outdir '${outdir}': ` +
        'written into a subfolder, or not written by this build.'
    );
  }
}
