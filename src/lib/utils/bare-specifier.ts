import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { lexImports } from './lex-imports.js';

export function isBare(specifier: string): boolean {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(specifier) || specifier.startsWith('node:');
}

// Static and dynamic imports alike; throws on a file the lexer cannot parse.
export function readImports(
  io: FileReaderPort,
  filePath: string,
  fileName: string
): { bare: string[]; relative: string[] } {
  const specifiers = lexImports(io.readText(filePath), fileName)
    .filter(imp => imp.d !== -2 && imp.n !== undefined)
    .map(imp => imp.n!);
  return {
    bare: specifiers.filter(isBare),
    relative: specifiers.filter(s => s.startsWith('./') || s.startsWith('../')),
  };
}

export function readBareImports(io: FileReaderPort, filePath: string, fileName: string): string[] {
  return readImports(io, filePath, fileName).bare;
}
