import type { FileReaderPort, StatInfo } from '../domain/utils/io-port.contract.js';

// ctime catches a replace that keeps size and restores an old mtime: no user-space call sets it.
export interface FileStamp {
  mtimeMs: number;
  ctimeMs?: number;
  size: number;
}

export const stampOf = ({ mtimeMs, ctimeMs, size }: FileStamp): FileStamp => ({
  mtimeMs,
  ctimeMs,
  size,
});

export function sameStamp(a: FileStamp | null, b: FileStamp | null): boolean {
  if (!a || !b) return a === b;
  return a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size;
}

/** `io.stat` is an lstat; this follows a symlink to its target. */
export function statTarget(io: FileReaderPort, path: string): StatInfo | null {
  const stat = io.stat(path);
  return stat?.isSymbolicLink ? io.stat(io.realpath(path)) : stat;
}
