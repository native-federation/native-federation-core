import * as path from 'path';
import type {
  MappingPackageConfig,
  SharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import { isExcluded, type MappingLookup, moduleFileOf } from './select-mappings.js';
import { normalizeSecondaries } from './package-secondaries.js';
import { quotedList } from '../utils/format-list.js';
import { isModuleFile, matchMapping } from './match-mapping.js';
import { isNonBarrelImport } from './validate-mappings.js';
import { parseWildcard, toGlobPattern, toPosix } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';

export interface MappingExpansionContext {
  io: FileReaderPort & GlobPort;
  workspaceRoot: string;
}

/**
 * The glob walks the whole subtree below the mapping, so it reaches installed packages and any
 * nested workspace. Their files are modules with barrel-shaped specifiers, so nothing further
 * down the pipeline would reject `@org/ui/node_modules/lodash`.
 */
const IGNORED_DIRS = ['**/node_modules/**'];

// The entry-point names a `*` entry's path matches on disk, named the way the walk names them.
export function expandWildcardMapping(
  mappedPath: string,
  mappedImport: string,
  ctx: MappingExpansionContext
): string[] {
  const pattern = parseWildcard(toPosix(path.relative(ctx.workspaceRoot, mappedPath)));

  // The port promises no order, and entry order decides the chunk bytes.
  const files = ctx.io
    .globFiles(toGlobPattern(pattern), { cwd: ctx.workspaceRoot, ignore: IGNORED_DIRS })
    .sort();

  const names = new Set<string>();
  const notEntryPoints: string[] = [];
  for (const file of files) {
    if (!isModuleFile(file)) continue;
    const absPath = path.join(ctx.workspaceRoot, toPosix(file).replace(/^\.\//, ''));
    const importName = matchMapping(absPath, { [mappedPath]: mappedImport });
    if (!importName) continue;
    if (isNonBarrelImport(importName)) notEntryPoints.push(importName);
    else names.add(importName);
  }

  if (notEntryPoints.length > 0) {
    logger.debug(
      `Mapping '${mappedImport}' skipped ${notEntryPoints.length} match(es) that are not entry points: ${notEntryPoints.join(', ')}.`
    );
  }
  return [...names];
}

type Packages = SharedMappingsConfig['packages'];

// What each package lists; see docs/architecture/mapping-packages.md.
export function listedMappings(
  packages: Packages,
  lookup: MappingLookup<MappingPackageConfig>,
  ctx: MappingExpansionContext
): ImportToPath {
  const fileOf = (specifier: string) =>
    moduleFileOf(ctx.io, ctx.workspaceRoot, lookup(specifier)!.path);
  const listed: ImportToPath = {};
  const list = (specifier: string) => {
    const file = fileOf(specifier);
    if (file) listed[specifier] = file;
  };

  for (const [name, pkg] of Object.entries(packages)) {
    const { glob, include } = normalizeSecondaries(name, pkg.secondaries);

    for (const [key, entryPath] of Object.entries(pkg.entries)) {
      if (!key.includes('*')) list(key);
      if (!glob || !key.includes('*')) continue;
      const names = expandWildcardMapping(path.resolve(ctx.workspaceRoot, entryPath), key, ctx);
      if (names.length === 0) {
        throw new Error(
          `'${key}' in mapping package '${name}' lists no entry point: glob found no module its ` +
            `path names, or only non-barrel files. Give the library an index file, ` +
            `or drop glob from '${name}'.`
        );
      }
      names.forEach(list);
    }

    for (const specifier of include) {
      if (specifier.includes('*') || isExcluded(specifier, pkg)) continue;
      const file = lookup(specifier)?.packageKey === name ? fileOf(specifier) : null;
      if (!file) throw new Error(`Could not resolve '${specifier}' in mapping package '${name}'.`);
      listed[specifier] = file;
    }
  }
  return listed;
}

// Without the walk only `glob` names what a `*` entry yields.
export function warnUnlistedWildcards(packages: Packages): void {
  for (const [name, pkg] of Object.entries(packages)) {
    const wildcards = Object.keys(pkg.entries).filter(key => key.includes('*'));
    if (wildcards.length === 0 || pkg.secondaries?.glob) continue;
    logger.warn(
      `Mapping package '${name}' publishes nothing of ${quotedList(wildcards)}: with ` +
        `ignoreUnusedDeps: false nothing is walked, so only glob lists their matches. Add ` +
        `.patch(['${name}'], { secondaries: { glob: true } }).`
    );
  }
}
