import * as path from 'path';
import * as ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';

// The permissive superset of what a mapped lib can spell -- extensionless specifiers, directory
// indexes, node16's `./x.js` naming `x.ts` -- and it needs no tsconfig.
export const BASE_OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.Latest,
  // Without this a .tsx file resolves but is dropped from the program: file inclusion filters
  // on the supported extensions, which only carry .tsx once `jsx` is set.
  jsx: ts.JsxEmit.Preserve,
  noLib: true,
  skipLibCheck: true,
};

// The contract lets `readText` throw, and a provider method never does.
export function readOrUndefined(io: FileReaderPort, file: string): string | undefined {
  try {
    return io.isFile(file) ? io.readText(file) : undefined;
  } catch {
    return undefined;
  }
}

export type ParseFile = (file: string, text: string) => ts.SourceFile;

export const parseFresh: ParseFile = (file, text) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

export function compilerHost(io: FileReaderPort, parse: ParseFile = parseFresh): ts.CompilerHost {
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
