import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';

// Through its symlinks, as far as the path exists: a deleted path keeps its missing tail, below its
// nearest existing ancestor's real path.
function realPathCore(io: FileReaderPort, p: string): string {
  let existing = path.resolve(p);
  const missing: string[] = [];
  while (!io.exists(existing) && path.dirname(existing) !== existing) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(io.realpath(existing), ...missing);
}

export interface RealPaths {
  dir(dir: string): string;
  // The file's folder through its symlinks, the file name as given: a bundler may report a path
  // through a symlinked folder, and the file itself is not resolved.
  file(file: string): string;
  clear(): void;
}

// One realpath per folder until clear().
export function createRealPaths(io: FileReaderPort): RealPaths {
  const dirs = new Map<string, string>();
  const dir = (p: string): string => {
    let real = dirs.get(p);
    if (real === undefined) dirs.set(p, (real = realPathCore(io, p)));
    return real;
  };
  return {
    dir,
    file: file => path.join(dir(path.dirname(path.resolve(file))), path.basename(file)),
    clear: () => dirs.clear(),
  };
}
