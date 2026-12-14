import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';

// Through its symlinks, as far as the path exists: a deleted path keeps its missing tail, below its
// nearest existing ancestor's real path.
export function realPathCore(io: FileReaderPort, p: string): string {
  let existing = path.resolve(p);
  const missing: string[] = [];
  while (!io.exists(existing) && path.dirname(existing) !== existing) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(io.realpath(existing), ...missing);
}

// The file's folder through its symlinks, the file name as given: a bundler may report a path
// through a symlinked folder, and the file itself is not resolved.
export function realDirCore(io: FileReaderPort, file: string): string {
  return path.join(realPathCore(io, path.dirname(path.resolve(file))), path.basename(file));
}
