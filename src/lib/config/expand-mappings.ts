import * as path from 'path';
import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { GlobPort } from '../domain/utils/io-port.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import {
  type MappingCollector,
  mappingCollector,
  resolveMappingConfig,
  withoutSkippedMappings,
} from './mapping-utils.js';
import { isModuleFile, matchMapping } from './match-mapping.js';
import { isNonBarrelImport } from './validate-mappings.js';
import { parseWildcard, toGlobPattern, toPosix } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';

export interface MappingExpansionContext {
  io: GlobPort;
  workspaceRoot: string;
}

/**
 * The glob walks the whole subtree below the mapping, so it reaches installed packages and any
 * nested workspace. Their files are modules with barrel-shaped specifiers, so nothing further
 * down the pipeline would reject `@org/ui/node_modules/lodash`.
 */
const IGNORED_DIRS = ['**/node_modules/**'];

export function isWildcardMapping(mappedPath: string, mappedImport: string): boolean {
  return mappedPath.includes('*') || mappedImport.includes('*');
}

/**
 * Turns a wildcard mapping into the concrete entry points it stands for. A path containing a
 * wildcard segment is not something the bundler can resolve, so it has to be walked on disk;
 * the reachability pass is the only other thing that can materialise one.
 *
 * Naming goes through `matchMapping`, the same rule reachability uses, so an entry point is
 * never advertised under a specifier the other path would not have produced. The glob is a
 * guess about what consumers import, so it only yields entry-point-shaped specifiers; anything
 * genuinely deep-imported is added by the reachability walk, which has the evidence.
 */
export function expandWildcardMapping(
  mappedPath: string,
  mappedImport: string,
  ctx: MappingExpansionContext
): ImportToPath {
  const pattern = parseWildcard(toPosix(path.relative(ctx.workspaceRoot, mappedPath)));
  if (!pattern.hasWildcard) {
    logger.warn(`Mapping '${mappedImport}' has no wildcard to expand and was not shared.`);
    return {};
  }

  // The port promises no order, and entry order decides the chunk bytes.
  const files = ctx.io
    .globFiles(toGlobPattern(pattern), { cwd: ctx.workspaceRoot, ignore: IGNORED_DIRS })
    .sort();

  const expanded: ImportToPath = {};
  const takenBy: Record<string, string> = {};
  const collisions: string[] = [];
  const notEntryPoints: string[] = [];

  for (const file of files) {
    if (!isModuleFile(file)) continue;

    const absPath = path.join(ctx.workspaceRoot, toPosix(file).replace(/^\.\//, ''));
    const importName = matchMapping(absPath, { [mappedPath]: mappedImport });
    if (!importName) continue;

    if (isNonBarrelImport(importName)) {
      notEntryPoints.push(importName);
      continue;
    }

    // Two files can resolve to one specifier ('x.ts' and 'x/index.ts'); advertising both
    // would put duplicate keys in the import map, so the first wins.
    if (takenBy[importName]) {
      collisions.push(`${importName} (${absPath}, kept ${takenBy[importName]})`);
      continue;
    }

    takenBy[importName] = absPath;
    expanded[importName] = absPath;
  }

  if (notEntryPoints.length > 0) {
    logger.debug(
      `Mapping '${mappedImport}' skipped ${notEntryPoints.length} match(es) that are not entry points: ${notEntryPoints.join(', ')}.`
    );
  }

  if (collisions.length > 0) {
    logger.warn(
      `Mapping '${mappedImport}' expanded to duplicate imports; extra matches dropped: ${collisions.join(', ')}.`
    );
  }

  if (Object.keys(expanded).length === 0) {
    logger.warn(
      notEntryPoints.length > 0
        ? `Mapping '${mappedImport}' matched only implementation files, no entry points, and was not shared.`
        : `Mapping '${mappedImport}' matched no files on disk and was not shared.`
    );
  }

  return expanded;
}

/**
 * The `ignoreUnusedDeps: false` path: nothing is pruned, but wildcard mappings still have to
 * become real entry points, and only `resolveGlob` can do that here.
 */
export function expandOrDropWildcards(
  config: UnresolvedFederationConfig,
  ctx: MappingExpansionContext
): ImportToPath {
  const result = mappingCollector(Object.keys(config.sharedMappings));
  const dropped: string[] = [];

  for (const [mappedImport, mappedPath] of Object.entries(config.sharedMappings)) {
    if (!isWildcardMapping(mappedPath, mappedImport)) {
      result.add(mappedImport, mappedPath, mappedImport);
      continue;
    }

    const mappingConfig = resolveMappingConfig(mappedImport, config);
    if (mappingConfig.resolveGlob) {
      addExpansion(result, mappedPath, mappedImport, ctx);
      continue;
    }

    dropped.push(mappedImport);
  }

  if (dropped.length > 0) {
    logger.warn(
      `Sharing mapped paths with wildcards (*) needs either the ignoreUnusedDeps feature or 'includeSecondaries: { resolveGlob: true }'. Dropped: ${dropped.join(', ')}.`
    );
  }

  return withoutSkippedMappings(result.mappings, config.skip);
}

export function addExpansion(
  into: MappingCollector,
  mappedPath: string,
  mappedImport: string,
  ctx: MappingExpansionContext
): void {
  for (const [specifier, file] of Object.entries(
    expandWildcardMapping(mappedPath, mappedImport, ctx)
  )) {
    into.add(specifier, file, mappedImport);
  }
}
