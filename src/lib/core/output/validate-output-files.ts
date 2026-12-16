import * as path from 'path';
import type { OutputFile } from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { resolveOutputPath } from '../../utils/output-path.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { formatList } from '../../utils/format-list.js';

export function validateOutputFiles(fedOptions: BuildContext, files: OutputFile[]): void {
  validateOutputFilesCore(nodeIo, resolveOutputPath(fedOptions), files);
}

// Runs after every bundle: one that empties the output folder deletes another's files, which a
// per-bundle check cannot see.
export function validateOutputFilesCore(
  io: FileReaderPort,
  outputDir: string,
  files: OutputFile[]
): void {
  const missing = files
    .map(file => file.fileName)
    .filter(fileName => !io.exists(path.join(outputDir, fileName)));
  if (missing.length === 0) return;

  throw new Error(
    `NFBuildAdapter.build reported ${formatList(missing, 3)}, missing from '${outputDir}': written ` +
      'into a subfolder, or deleted after it was written (e.g. by a bundle that empties the output ' +
      'folder).'
  );
}
