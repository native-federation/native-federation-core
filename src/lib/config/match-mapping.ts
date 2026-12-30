import * as path from 'path';
import type { PathToImport } from '../domain/utils/mapped-path.contract.js';
import {
  parseWildcard,
  substituteWildcard,
  toPosix,
  type WildcardPattern,
} from '../utils/path-patterns.js';

const MODULE_EXTENSION_PATTERN = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

// `x.d.css.ts` declares `x.css`; that form exists for `.ts` only.
const DECLARATION_PATTERN = /\.d\.([mc]?ts|[^./\\]+\.ts)$/;

/** A script or a declaration; anything else, such as a stylesheet, is the bundler's to read. */
export const isCode = (file: string): boolean => MODULE_EXTENSION_PATTERN.test(file);

export function isModuleFile(filePath: string): boolean {
  return MODULE_EXTENSION_PATTERN.test(filePath) && !DECLARATION_PATTERN.test(filePath);
}

interface CompiledMapping extends WildcardPattern {
  sharedPath: string;
  sharedImport: string;
  withSep: string;
}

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
  return namesOf(filePath, compileMappings(sharedMappings))[0] ?? null;
}

export function namesOf(filePath: string, compiled: readonly CompiledMapping[]): string[] {
  const names: string[] = [];
  for (const { sharedPath, sharedImport, prefix, suffix, hasWildcard, withSep } of compiled) {
    if (hasWildcard) {
      if (!filePath.startsWith(prefix)) continue;
      if (suffix && !filePath.includes(suffix)) continue;
      // First-occurrence capture: the path may contain the suffix more than once.
      const captured = suffix
        ? filePath.slice(prefix.length, filePath.indexOf(suffix, prefix.length))
        : filePath.slice(prefix.length);
      names.push(substituteWildcard(sharedImport, toImportPath(captured)));
    } else if (filePath === sharedPath || filePath.startsWith(withSep)) {
      names.push(sharedImport);
    }
  }
  return names;
}

function toImportPath(filePath: string): string {
  const withoutExt = filePath.replace(MODULE_EXTENSION_PATTERN, '');
  const normalized = toPosix(withoutExt);
  return normalized.endsWith('/index') ? normalized.slice(0, -6) : normalized;
}
