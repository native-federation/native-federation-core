import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { FileImports } from '../domain/core/federation-info.contract.js';
import { lexImports } from './lex-imports.js';

export function isBare(specifier: string): boolean {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(specifier) || specifier.startsWith('node:');
}

export const isRelative = (specifier: string): boolean => /^\.\.?\//.test(specifier);

// Throws on a file the lexer cannot parse.
export function readImports(io: FileReaderPort, filePath: string, fileName: string): FileImports {
  // `n` is unset for import.meta and a computed import().
  const imports = lexImports(io.readText(filePath), fileName).filter(imp => imp.n !== undefined);
  const unique = (of: typeof imports) => [...new Set(of.map(imp => imp.n!))];
  const eager = unique(imports.filter(imp => imp.d === -1));
  const lazy = unique(imports.filter(imp => imp.d > -1));
  return { ...(eager.length > 0 && { static: eager }), ...(lazy.length > 0 && { dynamic: lazy }) };
}

export const allImports = (imports: FileImports): string[] => [
  ...(imports.static ?? []),
  ...(imports.dynamic ?? []),
];

export function readBareImports(io: FileReaderPort, filePath: string, fileName: string): string[] {
  return allImports(readImports(io, filePath, fileName)).filter(isBare);
}
