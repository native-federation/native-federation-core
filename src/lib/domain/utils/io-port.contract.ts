export type HashAlgorithm = 'md5' | 'sha256' | 'sha384' | 'sha512';

export interface Digest {
  hex(): string;
  base64(): string;
}

export interface StatInfo {
  mtimeMs: number;
  ctimeMs?: number;
  size: number;
  isSymbolicLink: boolean;
  ino?: number;
  birthtimeMs?: number;
}

export interface FileReaderPort {
  readText(path: string): string;
  readBytes(path: string): Uint8Array;
  exists(path: string): boolean;
  /** False when the path is missing, never throws. */
  isFile(path: string): boolean;
  /** False when the path is missing, never throws. */
  isDirectory(path: string): boolean;
  /** Names, not full paths; empty when the folder is missing. */
  readDir(path: string): string[];
  realpath(path: string): string;
  /** The path as disk spells it, including case on case-insensitive filesystems. */
  realpathNative(path: string): string;
  stat(path: string): StatInfo | null;
}

export interface FileWriterPort {
  writeText(path: string, data: string): void;
  mkdirp(path: string): void;
  copyFile(from: string, to: string): void;
  remove(path: string): void;
  /** Recursive; a missing directory is not an error. */
  removeDir(path: string): void;
}

export interface GlobPort {
  globFiles(pattern: string, opts: { cwd: string; ignore?: string[] }): string[];
}

export interface HashPort {
  hash(algorithm: HashAlgorithm, data: Uint8Array | string): Digest;
}

export interface WatchHandle {
  close(): void;
  /** Set when the watch failed, also after it opened: it is then closed and opened again. */
  failed?: boolean;
}

interface WatchOptions {
  recursive: boolean;
  poll?: { intervalMs: number };
}

export interface WatchPort {
  /**
   * `onEvent` receives the changed entry's filename relative to `path` (null when
   * the platform omits it). Watching a file reports that file's own basename, so a
   * caller that registered a file can ignore the argument.
   */
  watch(path: string, opts: WatchOptions, onEvent: (filename: string | null) => void): WatchHandle;
}

export interface IoPort extends FileReaderPort, FileWriterPort, GlobPort, HashPort, WatchPort {}
