import * as fs from 'fs';

/** Only `readText` throws; for a missing path the others answer false, empty or the path itself. */
export interface FileReader {
  readText(path: string): string;
  isFile(path: string): boolean;
  isDirectory(path: string): boolean;
  readDir(path: string): string[];
  realpath(path: string): string;
}

function orElse<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

const statOf = (path: string) => fs.statSync(path, { throwIfNoEntry: false });

export const diskReader: FileReader = {
  readText: path => fs.readFileSync(path, 'utf-8'),
  isFile: path => orElse(() => statOf(path)?.isFile() ?? false, false),
  isDirectory: path => orElse(() => statOf(path)?.isDirectory() ?? false, false),
  readDir: path => orElse(() => fs.readdirSync(path), []),
  realpath: path => orElse(() => fs.realpathSync(path), path),
};
