import * as path from 'path';
import type { PathToImport } from '../domain/utils/mapped-path.contract.js';
import {
  parseWildcard,
  substituteWildcard,
  toPosix,
  type WildcardPattern,
} from '../utils/path-patterns.js';

const MODULE_EXTENSION_PATTERN = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const DECLARATION_PATTERN = /\.d\.(ts|mts|cts)$/;

export function isModuleFile(filePath: string): boolean {
  return MODULE_EXTENSION_PATTERN.test(filePath) && !DECLARATION_PATTERN.test(filePath);
}

interface CompiledMapping extends WildcardPattern {
  sharedPath: string;
  sharedImport: string;
  withSep: string;
}

// The walk checks every file and import against the same mappings, so it compiles them once.
export function compileMappings(sharedMappings: PathToImport): CompiledMapping[] {
  return Object.entries(sharedMappings).map(([sharedPath, sharedImport]) => ({
    ...parseWildcard(sharedPath),
    sharedPath,
    sharedImport,
    withSep: sharedPath + path.sep,
  }));
}

export function isSharedMapping(filePath: string, sharedMappings: PathToImport): boolean {
  return isSharedCompiled(filePath, compileMappings(sharedMappings));
}

export function isSharedCompiled(filePath: string, compiled: readonly CompiledMapping[]): boolean {
  for (const { sharedPath, prefix, hasWildcard, withSep } of compiled) {
    if (hasWildcard) {
      if (filePath.startsWith(prefix)) return true;
    } else if (filePath.startsWith(withSep) || filePath === sharedPath) {
      return true;
    }
  }
  return false;
}

export function matchMapping(filePath: string, sharedMappings: PathToImport): string | null {
  return matchCompiled(filePath, compileMappings(sharedMappings));
}

// The one rule that turns a file into the specifier it is shared under, for the walk and the `glob`
// expansion alike, so the two cannot name an entry point differently.
export function matchCompiled(
  filePath: string,
  compiled: readonly CompiledMapping[]
): string | null {
  for (const { sharedPath, sharedImport, prefix, suffix, hasWildcard, withSep } of compiled) {
    if (hasWildcard) {
      if (!filePath.startsWith(prefix)) continue;
      if (suffix && !filePath.includes(suffix)) continue;
      // First-occurrence capture: the path may contain the suffix more than once.
      const captured = suffix
        ? filePath.slice(prefix.length, filePath.indexOf(suffix, prefix.length))
        : filePath.slice(prefix.length);
      return substituteWildcard(sharedImport, toImportPath(captured));
    } else if (filePath === sharedPath || isIndexOf(filePath, withSep)) {
      return sharedImport;
    }
  }
  return null;
}

const INDEX_PATTERN = /[\\/]index\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function isIndexOf(filePath: string, dirWithSep: string): boolean {
  return filePath.startsWith(dirWithSep) && INDEX_PATTERN.test(filePath);
}

function toImportPath(filePath: string): string {
  const withoutExt = filePath.replace(MODULE_EXTENSION_PATTERN, '');
  const normalized = toPosix(withoutExt);
  return normalized.endsWith('/index') ? normalized.slice(0, -6) : normalized;
}
