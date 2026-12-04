import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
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
): ImportToPath {
  const keys = Object.keys(aliases);
  const { patterns } = config.sharedMappings;
  // `[]` reads no alias file, so there are no keys to check a declaration against.
  if (patterns?.length === 0) return {};
  warnUnmatchedMappingPackages(Object.keys(config.sharedMappingPackages ?? {}), keys);
  warnUnmatchedMappingPatterns(patterns ?? [], keys, aliasSource);
  return withoutSkippedMappings(mapAliases(io, aliases, patterns), config.skip);
}

export function mapAliases(
  io: FileReaderPort,
  aliases: AliasMap,
  patterns: readonly string[] | null
): ImportToPath {
  const mappings: ImportToPath = {};
  for (const [key, targets] of Object.entries(aliases)) {
    // No target left: an empty list (TS5066, the compile's to report) or only '' targets. Of
    // several, the first that exists, as TypeScript tries them; a wildcard target is not checked.
    const target = targets.find(t => t.includes('*') || exists(io, t)) ?? targets[0];
    if (!target) continue;
    if (patterns === null || patterns.some(pattern => matchesWildcard(key, pattern))) {
      mappings[key] = resolveTarget(io, target);
    }
  }
  return mappings;
}

// A folder without an index file is still a module to TypeScript when its package.json points
// at one; see docs/architecture/shared-mappings.md, Limits.
function exists(io: FileReaderPort, target: string): boolean {
  return (
    !!resolveModuleFile(io, target) || io.isFile(path.join(path.resolve(target), 'package.json'))
  );
}

// Only a target that names nothing on disk gets an extension: a folder stays a folder, so
// everything under it keeps counting as part of the mapping.
function resolveTarget(io: FileReaderPort, libPath: string): string {
  if (libPath.includes('*') || io.isDirectory(libPath)) return libPath;
  return resolveModuleFile(io, libPath) ?? libPath;
}
