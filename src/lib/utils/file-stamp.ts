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
