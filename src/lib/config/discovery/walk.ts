import { resolveInstalledPackageInfo } from '../../utils/package/entry-point-resolver.js';
import { NOT_EXPORTED } from '../../utils/package/exports-resolver.js';
import { inferPackageFromSecondary, normalize } from '../../utils/normalize.js';
import { type PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { type FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { type ImportToPath, type PathToImport } from '../../domain/utils/mapped-path.contract.js';
import type {
  ExposeConfig,
  MappingPackageConfig,
} from '../../domain/config/federation-config.contract.js';
import { compileMappings, isSharedCompiled, matchCompiled } from '../match-mapping.js';
import { isExcluded, type MappingLookup, moduleFileOf } from '../select-mappings.js';
import { isOutsideNodeModules, matchesName, toPosix } from '../../utils/path-patterns.js';
import { isNonBarrelImport } from '../validate-mappings.js';
import { logger } from '../../utils/logger.js';
import { sharedPackage } from '../shared-entries.js';
import { resolveModuleFile } from '../../utils/module-file.js';
import * as path from 'path';
import semver from 'semver';
import type {
  ImportEdge,
  ModuleNavigator,
  ResolveScope,
} from '../../domain/core/providers.contract.js';
import { packagesOf, walkImports, type WalkedImports } from './walk-imports.js';
import { isBare } from '../../utils/bare-specifier.js';
import { alwaysPublished, type Discovery } from './published-packages.js';
import type { NormalizedSharedDependenciesConfig } from '../../domain/config/dependency-config.contract.js';

export interface WalkDeps {
  io: FileReaderPort;
  repo: PackageJsonRepository;
  navigator: ModuleNavigator;
}

// What the walk reached: the packages (`reached`, `importers`), the mapping names and the bare
// specifiers each mapping file imports, with the first file that imports each.
export interface WalkResult extends Discovery {
  mappings: ImportToPath;
  mappingImports: ReadonlyMap<string, string>;
}

// The run facts the walk starts from, and the part of the config it reads.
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

// `publish` names the mappings published of what is reached so far. What it publishes that the
// walk has not read is walked too, until nothing new is published; only then are the packages
// scanned, once.
export function walk(
  { io, repo, navigator: written }: WalkDeps,
  input: WalkInput,
  publish: (reached: ImportToPath) => ImportToPath
): WalkResult {
  const { workspaceRoot, entryPoints, externals, shared } = input;
  const deps = { io, repo, navigator: withoutEndSlash(written) };
  // An entry published unreached is walked too, so what it imports is reached; it is not
  // reached itself, or `prune: false` would publish its whole package.
  const seeds = alwaysPublished(shared);
  const mapped = mappedFiles(input.lookup, deps.io, workspaceRoot);
  const navigator = stopAtExternals(resolvingMappings(deps.navigator, mapped), externals);
  const scope = { aliases: deps.navigator.aliases() };
  const workspace = new Map<string, readonly ImportEdge[]>();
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
    walkImports(deps.io, navigator, roots, scope, workspace);
    mappings = resolveUsedMappings(workspace, workspaceRoot, input.sharedMappings, mapped);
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

// `buffer/` asks for the npm package instead of Node's own module; see docs/architecture/externals.md.
function withoutEndSlash(navigator: ModuleNavigator): ModuleNavigator {
  return {
    ...navigator,
    imports: (file, scope) =>
      navigator
        .imports(file, scope)
        .map(edge =>
          !edge.file && isBare(edge.specifier) && edge.specifier.endsWith('/')
            ? { ...edge, specifier: edge.specifier.slice(0, -1) }
            : edge
        ),
  };
}

// A `paths` alias can resolve an external into the workspace; its edge then loses the file, as an
// installed one has none, so the walk stops there too.
function stopAtExternals(
  navigator: ModuleNavigator,
  externals: readonly string[]
): ModuleNavigator {
  if (externals.length === 0) return navigator;
  const isExternal = (specifier: string) =>
    isBare(specifier) && externals.some(pattern => matchesName(specifier, pattern));
  return {
    ...navigator,
    imports: (file, scope) =>
      navigator
        .imports(file, scope)
        .map(edge => (edge.file && isExternal(edge.specifier) ? { ...edge, file: null } : edge)),
  };
}

// A mapped specifier resolves to its entry's path, so the walk reads what the bundles build. One
// its package excludes, or whose path names no module (a declaration included), is the
// navigator's, as TypeScript falls back past a missing `paths` target. Memoised: the answer
// depends on the specifier alone. See docs/architecture/shared-mappings.md.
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

function resolvingMappings(
  navigator: ModuleNavigator,
  mapped: (specifier: string) => string | null
): ModuleNavigator {
  return {
    ...navigator,
    imports: (file, scope) =>
      navigator.imports(file, scope).map(edge => {
        const target = mapped(edge.specifier);
        return target ? { ...edge, file: target } : edge;
      }),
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

// The analysis needs an existing file, while the bundler also accepts an extensionless path or
// a folder.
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

// The first workspace file that imports each bare specifier.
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

// Each package once per nearest node_modules of the files that import it: two can hold different
// installs, and a lookup per folder is slow in a large workspace.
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
  const stack: PendingPackage[] = [
    ...imports,
    ...seeds
      .filter(name => !packagesAndPeers.has(name))
      .map(name => ({ name, seed: true as const })),
  ];

  const warned = new Set<string>();
  const packageScope: ResolveScope = { aliases: {} };
  while (stack.length > 0) {
    const { name, importer, seed } = stack.pop()!;
    // see docs/architecture/externals.md
    if (externals.some(pattern => matchesName(name, pattern))) continue;

    // A custom entry names its file; any other name opens at its package's record.
    const custom = sharedPackage(shared, name)?.custom;
    const packageName = inferPackageFromSecondary(name);
    const pkg = custom ? undefined : sharedPackage(shared, packageName);

    // With `prune: false` a reached package publishes every listed entry, so each is walked.
    if (!seed && pkg?.secondaries.prune === false && !seeded.has(packageName)) {
      seeded.add(packageName);
      for (const key of Object.keys(pkg.entryPoints)) {
        if (key !== name) stack.push({ name: key, importer });
      }
    }

    if (pkg && importer)
      warnOnOtherVersion(packageName, pkg, importer, workspaceRoot, warned, deps);

    // see docs/architecture/package-resolution.md#which-install-the-walk-reads
    // A shared package opens at the package.json normalize recorded for it.
    const at =
      custom?.file ??
      pkg?.packageJson ??
      findInstalledPackage(name, importer, workspaceRoot, deps.repo);
    if (!at || opened.has(`${name}\0${at}`)) continue;
    opened.add(`${name}\0${at}`);
    const found = custom ? configuredFile(at, deps) : openPackage(name, at, platform, deps);
    if (!found) continue;

    const entryFile = resolveModuleFile(deps.io, found.entryPoint);
    if (!entryFile) continue;
    const entryPoint = deps.io.realpath(entryFile);
    if (scanned.has(entryPoint)) continue;
    scanned.add(entryPoint);

    const packageFiles = walkImports(deps.io, deps.navigator, [entryFile], packageScope);
    for (const peerDep of packagesOf(packageFiles)) {
      packagesAndPeers.add(peerDep);
      if (!importers.has(peerDep)) {
        importers.set(peerDep, toPosix(path.relative(workspaceRoot, found.directory)));
      }
      stack.push({ name: peerDep, importer: found.directory });
    }
  }
  return packagesAndPeers;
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
  { packageJson, version }: { packageJson?: string; version: string },
  importer: string,
  workspaceRoot: string,
  warned: Set<string>,
  { io, repo }: WalkDeps
): void {
  if (warned.has(name) || !isOutsideNodeModules(importer)) return;
  if (!packageJson || isOutsideNodeModules(packageJson)) return;
  const seen = repo.findDepPackageJson(name, importer);
  if (!seen || io.realpath(seen) === io.realpath(packageJson)) return;
  const seenVersion = installedVersion(repo, seen);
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
  // Where the entry's own bare imports resolve from.
  directory: string;
}

// A custom entry names its file instead of a package to resolve.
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
  if (!info || info === NOT_EXPORTED) return null;
  return { entryPoint: info.entryPoint, directory: deps.io.realpath(path.dirname(pkgJsonPath)) };
}

// A file matches one specifier: of two keys on one target the later wins.
function byPath(mappings: ImportToPath): PathToImport {
  const paths: PathToImport = {};
  for (const [mappedImport, mappedPath] of Object.entries(mappings))
    paths[mappedPath] = mappedImport;
  return paths;
}

function resolveUsedMappings(
  workspace: WalkedImports,
  workspaceRoot: string,
  selected: ImportToPath,
  mapped: (specifier: string) => string | null
): Pick<WalkResult, 'mappings' | 'mappingImports'> & { caseOnlyMisses: Set<string> } {
  const sharedMappings = byPath(selected);
  const compiled = compileMappings(sharedMappings);
  const usedMappings: ImportToPath = {};
  const matchesIgnoringCase = createCaseInsensitiveMatcher(sharedMappings);
  const caseOnlyMisses = new Set<string>();
  const specifiersInMappings = new Map<string, string>();

  for (const [fullFileName, edges] of workspace) {
    // Asset edges too: a `.json` or `.css` subpath of a mapping is checked like a script one (G4).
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
      // By the specifier it resolved through, else by path: of two keys on one file, path alone
      // picks one.
      const name = mapped(specifier) === file ? specifier : matchCompiled(file, compiled);
      if (name !== null) {
        // Inside a mapping, relative imports are the lib's own bundled code; only a barrel
        // imported by specifier is another entry point that must be published (core#135).
        const bySpecifier = !isNonBarrelImport(name) && specifier === name;
        // A name counts only for the file it resolves to: TypeScript never falls back to a
        // weaker key, so a file under one is not that name.
        if (mapped(name) === file && (!inMapping || bySpecifier)) usedMappings[name] = file;
      } else if (!inMapping && matchesIgnoringCase(file)) caseOnlyMisses.add(file);
    }
  }

  return {
    mappings: usedMappings,
    mappingImports: specifiersInMappings,
    caseOnlyMisses,
  };
}

/**
 * Diagnosis only: never decides whether a mapping is used. Lower-casing the set once keeps it
 * cheap enough for every unmatched import, which is what makes a partial mismatch visible.
 */
function createCaseInsensitiveMatcher(sharedMappings: PathToImport): (filePath: string) => boolean {
  const lowerCased = compileMappings(
    Object.fromEntries(
      Object.entries(sharedMappings).map(([sharedPath, sharedImport]) => [
        sharedPath.toLowerCase(),
        sharedImport,
      ])
    )
  );

  return filePath => matchCompiled(filePath.toLowerCase(), lowerCased) !== null;
}

/**
 * A case-only hit means one directory spelled two ways: the workspace root (see
 * utils/disk-case.ts), or a mis-cased tsconfig `paths` value that TypeScript resolves anyway on a
 * case-insensitive filesystem. `warnOnPublishedMappings` covers all-pruned; only this sees a
 * partial one.
 */
function warnOnCaseOnlyMisses(misses: ReadonlySet<string>): void {
  if (misses.size === 0) return;

  logger.warn(
    `${misses.size} import(s) match a shared mapping only when case is ignored, so those ` +
      `libraries were pruned from remoteEntry.json:\n` +
      [...misses].map(miss => `  - ${miss}`).join('\n')
  );
}
