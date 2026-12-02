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
