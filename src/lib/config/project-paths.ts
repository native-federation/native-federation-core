import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { toDiskCaseCore } from '../utils/disk-case.js';

export function resolveTsConfigCore(
  io: FileReaderPort,
  workspaceRoot: string,
  tsConfig: string
): string {
  const file = path.resolve(workspaceRoot, tsConfig);
  if (!io.isFile(file)) {
    const relative = path.isAbsolute(tsConfig)
      ? ''
      : ' A relative tsConfig is read against the workspace root.';
    throw new Error(
      `The tsconfig '${tsConfig}' resolves to ${file}, which does not exist.${relative}`
    );
  }
  return toDiskCaseCore(io, file);
}
