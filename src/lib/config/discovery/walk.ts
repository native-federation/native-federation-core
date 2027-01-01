import { resolveInstalledPackageInfo } from '../../utils/package/entry-point-resolver.js';
import { NOT_EXPORTED } from '../../utils/package/exports-resolver.js';
import { inferPackageFromSecondary, normalize } from '../../utils/normalize.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import type {
  ExposeConfig,
  MappingPackageConfig,
} from '../../domain/config/federation-config.contract.js';
import { compileMappings, isCode, isSharedCompiled, namesOf } from '../match-mapping.js';
import { isExcluded, type MappingLookup, moduleFileOf } from '../select-mappings.js';
import { isOutsideNodeModules, matchesName, toPosix } from '../../utils/path-patterns.js';
import { remembered } from '../link-exports.js';
import { isNonBarrelImport } from '../validate-mappings.js';
import { logger } from '../../utils/logger.js';
import { sharedPackage } from '../shared-entries.js';
import { sharedVersions } from '../share-utils.js';
import { resolveModuleFile } from '../../utils/module-file.js';
import * as path from 'path';
import semver from 'semver';
import type { Resolve } from '../../domain/core/analyzer.contract.js';
import type { PlatformAnalyzer } from '../../utils/package/declaration-script.js';
import {
  packagesOf,
  walkImports,
  withoutQuery,
  type WalkedEdge,
  type WalkedImports,
} from './walk-imports.js';
import { isBare } from '../../utils/bare-specifier.js';
import { alwaysPublished, type Discovery } from './published-packages.js';
import type {
  NormalizedSharedDependenciesConfig,
  NormalizedSharedPackage,
} from '../../domain/config/dependency-config.contract.js';

export interface WalkDeps {
  io: FileReaderPort;
  repo: PackageJsonRepository;
  analyzer: PlatformAnalyzer;
}

export interface WalkResult extends Discovery {
  mappings: ImportToPath;
  mappingImports: ReadonlyMap<string, string>;
}

export interface WalkInput {
  workspaceRoot: string;
  entryPoints: readonly string[];
  externals: readonly string[];
  exposes?: Record<string, ExposeConfig>;
  sharedMappings: ImportToPath;
  lookup: MappingLookup<MappingPackageConfig>;
  shared: NormalizedSharedDependenciesConfig;
  platform: 'browser' | 'node';
}

export function walk(
  deps: WalkDeps,
  input: WalkInput,
  publish: (reached: ImportToPath) => ImportToPath
): WalkResult {
  const { workspaceRoot, entryPoints, externals, shared } = input;
  // Walked but not reached, or `prune: false` would publish their whole package.
  const seeds = alwaysPublished(shared);
  const mapped = mappedFiles(input.lookup, deps.io, workspaceRoot);
  const { analyzer } = deps;
  const resolveAliased = analyzer.resolver();
  const isExternal = (specifier: string) =>
    isBare(specifier) && externals.some(pattern => matchesName(specifier, pattern));
  // A `paths` alias can resolve an external into the workspace; without a file the walk stops there.
  const resolve: Resolve = (specifier, fromFile) =>
    isExternal(specifier) ? null : (mapped(specifier) ?? resolveAliased(specifier, fromFile));
  const workspace = new Map<string, readonly WalkedEdge[]>();
  const freshRoots = (published: ImportToPath) =>
    Object.values(published)
      .map(file => resolveModuleFile(deps.io, file))
      .filter((file): file is string => !!file && !workspace.has(file));

  const publishedRoots = freshRoots(publish({}));
  const exposed = Object.values(input.exposes ?? {}).map(e => e.file);
  if (exposed.length + entryPoints.length + publishedRoots.length + seeds.length === 0)
    throw new Error(
      'No file to find the used shared packages from: expose a module in the federation config, ' +
        'pass the adapter option `entryPoints`, or list an entry in `secondaries.include`.'
    );

  let roots = [
    ...exposed.map(file => resolveEntryPoint(deps.io, workspaceRoot, file, 'exposes')),
    ...resolveEntryPoints(deps.io, workspaceRoot, entryPoints),
    ...publishedRoots,
  ];
  let mappings;
  do {
    walkImports(deps.io, analyzer, roots, resolve, workspace);
    mappings = resolveUsedMappings(workspace, workspaceRoot, input.sharedMappings, mapped, publish);
    roots = freshRoots(publish(mappings.mappings));
  } while (roots.length > 0);
  warnOnCaseOnlyMisses(mappings.caseOnlyMisses);

  const importers = importersOf(workspace, workspaceRoot);
  return {
    reached: addTransientDeps(
      workspaceImports(deps.io, workspace),
      seeds,
      { workspaceRoot, shared, importers },
      deps,
      input.platform,
      externals
    ),
    importers,
    mappings: mappings.mappings,
    mappingImports: mappings.mappingImports,
  };
}

// Null leaves the specifier to the analyzer: see docs/architecture/shared-mappings.md.
function mappedFiles(
  lookup: MappingLookup<MappingPackageConfig>,
  io: FileReaderPort,
  workspaceRoot: string
): (specifier: string) => string | null {
  const known = new Map<string, string | null>();
  const resolve = (specifier: string): string | null => {
    const match = isBare(specifier) ? lookup(specifier) : undefined;
    if (!match || isExcluded(specifier, match.package)) return null;
    return moduleFileOf(io, workspaceRoot, match.path);
  };
  return specifier => {
    if (!known.has(specifier)) known.set(specifier, resolve(specifier));
    return known.get(specifier)!;
  };
}

// Also when no walk runs: an adapter builds each of them with core's bareImports.
export const resolveEntryPoints = (
  io: FileReaderPort,
  workspaceRoot: string,
  entryPoints: readonly string[]
): string[] =>
  entryPoints.map(file =>
    resolveEntryPoint(io, workspaceRoot, file, 'adapter option `entryPoints`')
  );

function resolveEntryPoint(
  io: FileReaderPort,
  workspaceRoot: string,
  entryPoint: string,
  origin: string
): string {
  const absolute = path.resolve(workspaceRoot, entryPoint);
  const resolved = resolveModuleFile(io, absolute);
  if (!resolved) {
    throw new Error(
      `Entry point '${entryPoint}' (${origin}) does not exist: no file, no file with a ` +
        `module extension and no folder with an index file at ${absolute}.`
    );
  }
  return resolved;
}

interface PendingPackage {
  name: string;
  importer?: string;
  seed?: true;
}

function importersOf(workspace: WalkedImports, workspaceRoot: string): Map<string, string> {
  const importers = new Map<string, string>();
  for (const [file, edges] of workspace) {
    for (const { specifier, file: target, kind } of edges) {
      if (!target && kind === 'value' && isBare(specifier) && !importers.has(specifier)) {
        importers.set(specifier, toPosix(path.relative(workspaceRoot, file)));
      }
    }
  }
  return importers;
}

// Once per nearest node_modules: two can hold different installs, and a lookup per folder is slow.
function workspaceImports(io: FileReaderPort, workspace: WalkedImports): PendingPackage[] {
  const nearest = new Map<string, string>();
  const nearestInstall = (dir: string): string => {
    const known = nearest.get(dir);
    if (known !== undefined) return known;
    const parent = path.dirname(dir);
    const found =
      parent === dir || io.isDirectory(path.join(dir, 'node_modules'))
        ? dir
        : nearestInstall(parent);
    nearest.set(dir, found);
    return found;
  };
  const importers = new Map<string, string>();
  const pending = new Map<string, PendingPackage>();
  for (const [file, edges] of workspace) {
    const folder = path.dirname(file);
    const importer = importers.get(folder) ?? nearestInstall(io.realpath(folder));
    importers.set(folder, importer);
    for (const { specifier: name, file: target, kind } of edges) {
      if (target || kind !== 'value' || !isBare(name)) continue;
      pending.set(`${name}\0${importer}`, { name, importer });
    }
  }
  return [...pending.values()];
}

interface WalkScope {
  workspaceRoot: string;
  shared: NormalizedSharedDependenciesConfig;
  importers: Map<string, string>;
}

function addTransientDeps(
  imports: readonly PendingPackage[],
  seeds: readonly string[],
  { workspaceRoot, shared, importers }: WalkScope,
  deps: WalkDeps,
  platform: 'browser' | 'node',
  externals: readonly string[]
) {
  const packagesAndPeers = new Set<string>(imports.map(({ name }) => name));
  const opened = new Set<string>();
  const scanned = new Set<string>();
  const seeded = new Set<string>();
  // `ui/theme.css` uses no script of `ui`.
  const assets = new Set<string>();
  const stack: PendingPackage[] = [
    ...imports,
    ...seeds
      .filter(name => !packagesAndPeers.has(name))
      .map(name => ({ name, seed: true as const })),
  ];

  const warned = new Set<string>();
  const resolveInPackage = deps.analyzer.resolver({}, platform);
  // Entry points of one package share inner files. Each still walks them: that keeps the order.
  const analyzer = { imports: remembered(file => deps.analyzer.imports(file)) };
  while (stack.length > 0) {
    const { name, importer, seed } = stack.pop()!;
    // see docs/architecture/externals.md
    if (assets.has(name) || externals.some(pattern => matchesName(name, pattern))) continue;

    const custom = sharedPackage(shared, name)?.custom;
    const packageName = inferPackageFromSecondary(name);
    const pkg = custom ? undefined : sharedPackage(shared, packageName);

    // see docs/architecture/package-resolution.md#which-install-the-walk-reads
    const at =
      custom?.file ??
      pkg?.packageJson ??
      findInstalledPackage(name, importer, workspaceRoot, deps.repo);
    const isOpened = opened.has(`${name}\0${at}`);
    opened.add(`${name}\0${at}`);
    const open = () =>
      custom
        ? configuredFile(custom.file, deps)
        : openPackage(withoutQuery(name), at!, platform, deps);
    const found = at && !isOpened ? open() : null;
    const entryFile = found && resolveModuleFile(deps.io, found.entryPoint);
    if (entryFile && !isCode(entryFile)) {
      assets.add(name);
      continue;
    }

    if (!seed && pkg?.secondaries.prune === false && !seeded.has(packageName)) {
      seeded.add(packageName);
      for (const key of Object.keys(pkg.entryPoints)) {
        if (key !== name) stack.push({ name: key, importer });
      }
    }

    if (pkg && importer)
      warnOnOtherVersion(packageName, pkg, importer, workspaceRoot, warned, deps);
    if (!found || !entryFile) continue;

    const entryPoint = deps.io.realpath(entryFile);
    if (scanned.has(entryPoint)) continue;
    scanned.add(entryPoint);

    const packageFiles = walkImports(deps.io, analyzer, [entryFile], resolveInPackage);
    for (const peerDep of packagesOf(packageFiles)) {
      packagesAndPeers.add(peerDep);
      if (!importers.has(peerDep)) {
        importers.set(peerDep, toPosix(path.relative(workspaceRoot, found.directory)));
      }
      stack.push({ name: peerDep, importer: found.directory });
    }
  }
  return new Set([...packagesAndPeers].filter(name => !assets.has(name)));
}

// Null for one without an exact version or a readable package.json: a warning fails no build.
function installedVersion(repo: PackageJsonRepository, packageJson: string): string | null {
  try {
    return semver.valid(repo.readJson(packageJson)['version']);
  } catch {
    return null;
  }
}

// Workspace code only: a package's own nested version is npm's everyday conflict. A package placed
// outside node_modules differs from the installed one on purpose.
function warnOnOtherVersion(
  name: string,
  pkg: NormalizedSharedPackage,
  importer: string,
  workspaceRoot: string,
  warned: Set<string>,
  { io, repo }: WalkDeps
): void {
  const { packageJson } = pkg;
  if (warned.has(name) || !isOutsideNodeModules(importer)) return;
  if (!packageJson || isOutsideNodeModules(packageJson)) return;
  const seen = repo.findDepPackageJson(name, importer);
  if (!seen || io.realpath(seen) === io.realpath(packageJson)) return;
  const seenVersion = installedVersion(repo, seen);
  const { version } = sharedVersions(name, pkg, repo);
  if (!seenVersion || seenVersion === version) return;
  warned.add(name);
  const root = io.realpath(workspaceRoot);
  const folder = (file: string, from: string) => toPosix(path.relative(from, path.dirname(file)));
  logger.warn(
    `'${name}' is shared at ${version} from ${folder(packageJson, workspaceRoot)}, ` +
      `but other code in the build sees ${seenVersion} in ${folder(seen, root)} and gets ` +
      `${version} in the browser. Install one version for both.`
  );
}

interface OpenedEntry {
  entryPoint: string;
  directory: string;
}

function configuredFile(entryPoint: string, deps: WalkDeps): OpenedEntry | null {
  const file = resolveModuleFile(deps.io, entryPoint);
  return file ? { entryPoint: file, directory: path.dirname(deps.io.realpath(file)) } : null;
}

function findInstalledPackage(
  name: string,
  importer: string | undefined,
  workspaceRoot: string,
  repo: PackageJsonRepository
): string | null {
  const root = normalize(workspaceRoot, true);
  for (const from of importer ? [importer, root] : [root]) {
    const pkgJsonPath = repo.findDepPackageJson(name, from);
    // The first install the importer sees decides, also when it resolves nothing.
    if (pkgJsonPath) return pkgJsonPath;
  }
  return null;
}

function openPackage(
  name: string,
  pkgJsonPath: string,
  platform: 'browser' | 'node',
  deps: WalkDeps
): OpenedEntry | null {
  let info;
  try {
    info = resolveInstalledPackageInfo(deps.repo, name, pkgJsonPath, platform);
  } catch {
    logger.warn(
      `${pkgJsonPath} cannot be read, so what '${name}' imports is not followed, and a shared ` +
        'package only it imports is not published.'
    );
    return null;
  }
  if (info === NOT_EXPORTED) return null;
  const directory = path.dirname(pkgJsonPath);
  // Without an `exports`, any file of the package can be named, a stylesheet too.
  const named = path.join(directory, name.slice(inferPackageFromSecondary(name).length));
  const entryPoint = info?.entryPoint ?? (deps.io.isFile(named) ? named : null);
  return entryPoint ? { entryPoint, directory: deps.io.realpath(directory) } : null;
}

// `@org/ui/dist/ui` gives `@org`, `@org/ui`, `@org/ui/dist` and itself: a library's own name comes
// before that of the built file in it.
function shortestFirst(name: string): string[] {
  const parts = name.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

function resolveUsedMappings(
  workspace: WalkedImports,
  workspaceRoot: string,
  selected: ImportToPath,
  mapped: (specifier: string) => string | null,
  publish: (reached: ImportToPath) => ImportToPath
): Pick<WalkResult, 'mappings' | 'mappingImports'> & { caseOnlyMisses: Set<string> } {
  // One by one, since two keys may share a path.
  const compiled = Object.entries(selected).flatMap(([name, target]) =>
    compileMappings({ [target]: name })
  );
  const usedMappings: ImportToPath = {};
  const byRelativePath = new Set<string>();
  const matchesIgnoringCase = createCaseInsensitiveMatcher(selected);
  const caseOnlyMisses = new Set<string>();
  const specifiersInMappings = new Map<string, string>();

  for (const [fullFileName, edges] of workspace) {
    // Asset edges too: a `.json` or `.css` subpath of a mapping is checked like a script one.
    const inMapping = isSharedCompiled(fullFileName, compiled);
    if (inMapping) {
      const fileName = path.relative(workspaceRoot, fullFileName);
      for (const { specifier, kind } of edges) {
        if (kind !== 'type' && isBare(specifier) && !specifiersInMappings.has(specifier)) {
          specifiersInMappings.set(specifier, fileName);
        }
      }
    }

    for (const { specifier, file, kind } of edges) {
      if (!file || kind !== 'value') continue;
      // Inside a mapping, relative imports are the lib's own bundled code; only a barrel
      // imported by specifier is another entry point that must be published (core#135).
      if (mapped(specifier) !== file) {
        if (!inMapping) byRelativePath.add(file);
      } else if (!inMapping || !isNonBarrelImport(specifier)) usedMappings[specifier] = file;
    }
  }

  const namedByPath: ImportToPath = {};
  for (const file of byRelativePath) {
    const names = namesOf(file, compiled);
    // TypeScript never falls back to a weaker key, so a file under one is not that name.
    const name = names
      .flatMap(shortestFirst)
      .find(name => mapped(name) === file && !isNonBarrelImport(name));
    if (name) namedByPath[name] = file;
    else if (names.length === 0 && matchesIgnoringCase(file)) caseOnlyMisses.add(file);
  }

  // A file that is published under another name keeps that one.
  const published = Object.entries(publish({ ...usedMappings, ...namedByPath }));
  for (const [name, file] of Object.entries(namedByPath)) {
    const other = published.find(([key, target]) => key !== name && target === file);
    usedMappings[other?.[0] ?? name] = file;
  }

  return {
    mappings: usedMappings,
    mappingImports: specifiersInMappings,
    caseOnlyMisses,
  };
}

// Diagnosis only: never decides whether a mapping is used.
function createCaseInsensitiveMatcher(selected: ImportToPath): (filePath: string) => boolean {
  const lowerCased = compileMappings(
    Object.fromEntries(
      Object.entries(selected).map(([name, target]) => [target.toLowerCase(), name])
    )
  );

  return filePath => namesOf(filePath.toLowerCase(), lowerCased).length > 0;
}

// Core corrects letter case (see utils/disk-case.ts), but not in or below a symlink.
function warnOnCaseOnlyMisses(misses: ReadonlySet<string>): void {
  if (misses.size === 0) return;

  logger.warn(
    `${misses.size} import(s) match a shared mapping only when case is ignored, so those ` +
      `libraries were pruned from remoteEntry.json:\n` +
      [...misses].map(miss => `  - ${miss}`).join('\n')
  );
}
