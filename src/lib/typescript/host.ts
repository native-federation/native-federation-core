import * as path from 'path';
import ts from 'typescript';
import type { FileReader } from './file-reader.js';

// The permissive superset of what a lib can spell: no extension, a folder, `./x.js` for `x.ts`.
export const BASE_OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.Latest,
  // Without `jsx` a .tsx file resolves but is dropped from the program.
  jsx: ts.JsxEmit.Preserve,
  noLib: true,
  skipLibCheck: true,
};

/** Undefined for a missing file; any other read error is thrown, naming the file. */
export function readOrUndefined(io: FileReader, file: string): string | undefined {
  try {
    return io.readText(file);
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw new Error(`Could not read ${file}: ${message}`, { cause: e });
  }
}

export type ParseFile = (file: string, text: string) => ts.SourceFile;

export const parseFresh: ParseFile = (file, text) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

export function compilerHost(io: FileReader, parse: ParseFile = parseFresh): ts.CompilerHost {
  const caseSensitive = ts.sys?.useCaseSensitiveFileNames ?? true;
  const readFile = (file: string) => readOrUndefined(io, file);

  return {
    getSourceFile: file => {
      const text = readFile(file);
      return text === undefined ? undefined : parse(file, text);
    },
    writeFile: () => {},
    getCanonicalFileName: file => (caseSensitive ? file : file.toLowerCase()),
    getNewLine: () => '\n',
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => 'lib.d.ts',
    fileExists: file => io.isFile(file),
    readFile,
    directoryExists: dir => io.isDirectory(dir),
    getDirectories: dir => io.readDir(dir).filter(e => io.isDirectory(path.join(dir, e))),
    realpath: file => io.realpath(file),
    useCaseSensitiveFileNames: () => caseSensitive,
  };
}
