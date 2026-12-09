import * as path from 'path';
import type {
  MappingPackageConfig,
  SharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import { isExcluded, type MappingLookup } from './select-mappings.js';
import { normalizeSecondaries } from './package-secondaries.js';
import { resolveModuleFile } from '../utils/module-file.js';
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

  return expanded;
}

type Packages = SharedMappingsConfig['packages'];

// What each package lists, the way a shared package lists its `exports`: its literal entry keys,
// with `glob` the matches of its `*` entries on disk, and each literal `include`, which must
// resolve through an entry of its own. A `*` include lists nothing; it filters what is listed or
// reached. See docs/architecture/mapping-packages.md.
export function listedMappings(
  table: ImportToPath,
  packages: Packages,
  lookup: MappingLookup<MappingPackageConfig>,
  ctx: MappingExpansionContext
): ImportToPath {
  // The lookup decides the file: a glob match another entry owns is that entry's, and TypeScript
  // never resolves it where its path names nothing.
  const fileOf = (specifier: string) =>
    resolveModuleFile(ctx.io, path.resolve(ctx.workspaceRoot, lookup(specifier)!.path));
  const listed: ImportToPath = Object.fromEntries(
    Object.entries(table).filter(([key]) => !key.includes('*'))
  );

  for (const [name, pkg] of Object.entries(packages)) {
    const notResolved = (specifier: string) =>
      new Error(`Could not resolve '${specifier}' in mapping package '${name}'.`);
    const { glob, include } = normalizeSecondaries(name, pkg.secondaries);

    for (const [key, entryPath] of Object.entries(pkg.entries)) {
      if (!glob || !key.includes('*')) continue;
      const matches = expandWildcardMapping(path.resolve(ctx.workspaceRoot, entryPath), key, ctx);
      if (Object.keys(matches).length === 0) {
        throw new Error(
          `'${key}' in mapping package '${name}' lists no entry point: glob found no module its ` +
            `path names, or only files whose names keep a dot. Give the library an index file, ` +
            `or drop glob from '${name}'.`
        );
      }
      for (const specifier of Object.keys(matches)) {
        const file = fileOf(specifier);
        if (file) listed[specifier] = file;
      }
    }

    for (const specifier of include) {
      if (specifier.includes('*') || isExcluded(specifier, pkg)) continue;
      const file = lookup(specifier)?.packageKey === name ? fileOf(specifier) : null;
      if (!file) throw notResolved(specifier);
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
