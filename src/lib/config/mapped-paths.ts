import * as path from 'path';
import * as ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { PathToImport } from '../domain/utils/mapped-path.contract.js';
import type { DeclaredFederationConfig } from '../domain/config/federation-config.contract.js';
import { matchesWildcard } from '../utils/path-patterns.js';
import { withoutSkippedMappings } from './mapping-utils.js';
import { warnUnmatchedMappingPackages, warnUnmatchedMappingPatterns } from './validate-mappings.js';
import { resolveModuleFile } from '../utils/module-file.js';
import type { AliasMap } from '../domain/core/providers.contract.js';

// The declared selection matched against the alias keys; the two warnings need every key, not
// just the selected ones.
export function resolveSharedMappingsCore(
  io: FileReaderPort,
  config: Pick<DeclaredFederationConfig, 'sharedMappings' | 'sharedMappingPackages' | 'skip'>,
  aliases: AliasMap,
  aliasSource: string | null
): PathToImport {
  const keys = Object.keys(aliases);
  const { patterns } = config.sharedMappings;
  warnUnmatchedMappingPackages(Object.keys(config.sharedMappingPackages ?? {}), keys);
  warnUnmatchedMappingPatterns(patterns ?? [], keys, aliasSource);
  return withoutSkippedMappings(mapAliases(io, aliases, patterns), config.skip);
}

export function mapAliases(
  io: FileReaderPort,
  aliases: AliasMap,
  patterns: readonly string[] | null
): PathToImport {
  const mappedPaths: PathToImport = {};
  for (const [key, targets] of Object.entries(aliases)) {
    // No target left: an empty list (TS5066, the compile's to report) or only '' targets.
    const target = targets[0];
    if (!target) continue;
    if (patterns === null || patterns.some(pattern => matchesWildcard(key, pattern))) {
      mappedPaths[resolveTarget(io, target)] = key;
    }
  }
  return mappedPaths;
}

// Only a target that names nothing on disk gets an extension: a folder stays a folder, so
// everything under it keeps counting as part of the mapping.
function resolveTarget(io: FileReaderPort, libPath: string): string {
  if (libPath.includes('*') || io.isDirectory(libPath)) return libPath;
  return resolveModuleFile(io, libPath) ?? libPath;
}

// Resolved like the compile resolves them: through `extends`, against `baseUrl` or else the
// tsconfig that defines `paths` (core#149).
export function readAliases(io: FileReaderPort, tsConfigPath: string): AliasMap {
  const { config, error } = ts.readConfigFile(tsConfigPath, file => readOrUndefined(io, file));
  if (error) {
    throw new Error(
      `Could not parse ${tsConfigPath}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`
    );
  }

  // Only `options` is read; an empty `readDirectory` keeps TypeScript from walking `include`.
  // Option diagnostics are the compile's to report, but a broken `extends` chain would silently
  // drop the inherited `paths`, so those are rethrown.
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

  const aliases: Record<string, string[]> = {};
  if (!options.paths) return aliases;

  const base = path.normalize(pathsBase(options, tsConfigPath));
  for (const [key, targets] of Object.entries(options.paths)) {
    // An empty substitution would name the whole base folder; a non-string one is TS5064 for the
    // compile to report. Neither is a mapping target.
    aliases[key] = targets
      .filter((t: unknown) => typeof t === 'string' && t)
      .map(t => path.normalize(path.join(base, t)));
  }
  return aliases;
}

// 5083 "Cannot read file" (relative `extends`), 6053 "File not found" (package `extends`).
const EXTENDS_DIAGNOSTICS = new Set([5083, 6053]);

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

function readOrUndefined(io: FileReaderPort, file: string): string | undefined {
  return io.isFile(file) ? io.readText(file) : undefined;
}
