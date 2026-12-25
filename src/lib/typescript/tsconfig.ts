import * as path from 'path';
import ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { AliasMap } from '../domain/core/providers.contract.js';
import { toPosix } from '../utils/path-patterns.js';
import { readOrUndefined } from './host.js';

// 5083 "Cannot read file" (relative `extends`), 6053 "File not found" (package `extends`).
const EXTENDS_DIAGNOSTICS = new Set([5083, 6053]);

export function readCompilerOptions(io: FileReaderPort, tsConfigPath: string): ts.CompilerOptions {
  // TypeScript cannot report a parse error for a path with backslashes.
  const { config, error } = ts.readConfigFile(toPosix(tsConfigPath), () =>
    readOrUndefined(io, tsConfigPath)
  );
  if (error) {
    throw new Error(
      `Could not parse ${tsConfigPath}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`
    );
  }

  // Only `options` is read; an empty `readDirectory` keeps TypeScript from walking `include`.
  // Option diagnostics are the compile's to report, but a broken `extends` chain would silently
  // drop the inherited options, so those are rethrown.
  const host: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    readDirectory: () => [],
    fileExists: file => io.isFile(file),
    readFile: file => readOrUndefined(io, file),
  };
  const { options, errors } = ts.parseJsonConfigFileContent(
    config,
    host,
    path.dirname(tsConfigPath),
    undefined,
    tsConfigPath
  );

  const extendsErrors = errors.filter(e => EXTENDS_DIAGNOSTICS.has(e.code));
  if (extendsErrors.length) {
    const messages = extendsErrors.map(e => ts.flattenDiagnosticMessageText(e.messageText, '\n'));
    throw new Error(
      `Could not resolve the extends chain of ${tsConfigPath}: ${messages.join('; ')}`
    );
  }
  return options;
}

// Resolved like the compile resolves them: through `extends`, against `baseUrl` or else the
// tsconfig that defines `paths` (core#149).
export function readAliases(
  io: FileReaderPort,
  tsConfigPath: string,
  options = readCompilerOptions(io, tsConfigPath)
): AliasMap {
  const aliases: Record<string, string[]> = {};
  if (!options.paths) return aliases;

  const base = path.normalize(pathsBase(options, tsConfigPath));
  for (const [key, targets] of Object.entries(options.paths)) {
    // An empty substitution would name the whole base folder; a non-string one is TS5064 for the
    // compile to report. Neither is a mapping target.
    aliases[key] = targets
      .filter((t: unknown) => typeof t === 'string' && t)
      .map(t => path.resolve(base, t));
  }
  return aliases;
}

function pathsBase(options: ts.CompilerOptions, tsConfigPath: string): string {
  if (options.baseUrl) return options.baseUrl;

  // Internal: the directory of the tsconfig that defines `paths`, set by every TypeScript in the
  // dependency range. Guessed wrong, every mapping would point at a missing file without a word.
  const pathsBasePath = options['pathsBasePath'];
  if (typeof pathsBasePath !== 'string') {
    throw new Error(
      `TypeScript ${ts.version} no longer reports where the "paths" of ${tsConfigPath} are ` +
        'defined; set "baseUrl" next to them to work around it.'
    );
  }
  return pathsBasePath;
}
