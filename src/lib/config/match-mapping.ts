import * as path from 'path';
import type { PathToImport } from '../domain/utils/mapped-path.contract.js';
import {
  parseWildcard,
  substituteWildcard,
  toPosix,
  type WildcardPattern,
} from '../utils/path-patterns.js';

const MODULE_EXTENSION_PATTERN = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Declaration files describe a module, they are not one. */
const DECLARATION_PATTERN = /\.d\.(ts|mts|cts)$/;

export function isModuleFile(filePath: string): boolean {
  return MODULE_EXTENSION_PATTERN.test(filePath) && !DECLARATION_PATTERN.test(filePath);
}

interface CompiledMapping extends WildcardPattern {
  sharedPath: string;
  sharedImport: string;
  /** `sharedPath + path.sep`, built once instead of on every comparison. */
  withSep: string;
}

/**
 * Parses each mapping once. The reachability walk checks every file and import against the same
 * mappings, so it compiles them before its loop instead of re-parsing them on every call.
 */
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

/**
 * The single rule that turns a file into the import specifier it is shared under. Both the
 * reachability walk and the `resolveGlob` expansion go through here, so an entry point cannot
 * end up advertised under a name the other side would not have produced.
 */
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

/**
 * Detect if it's a barrel file which is inferred by typescript
 */
const INDEX_PATTERN = /[\\/]index\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function isIndexOf(filePath: string, dirWithSep: string): boolean {
  return filePath.startsWith(dirWithSep) && INDEX_PATTERN.test(filePath);
}

function toImportPath(filePath: string): string {
  const withoutExt = filePath.replace(MODULE_EXTENSION_PATTERN, '');
  const normalized = toPosix(withoutExt);
  return normalized.endsWith('/index') ? normalized.slice(0, -6) : normalized;
}
