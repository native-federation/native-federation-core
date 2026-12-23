import * as path from 'path';
import type { FileReaderPort, HashPort } from '../../domain/utils/io-port.contract.js';
import type { NormalizedSharedDependenciesConfig } from '../../domain/config/dependency-config.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { getPkgFolder } from '../../utils/io/package-json-repository.js';
import { readBareImports } from '../../utils/bare-specifier.js';
import { matchesName } from '../../utils/path-patterns.js';
import { isScript } from '../../utils/script-file.js';
import type { CacheMetadata } from './cache-persistence.js';

const DEPENDENCY_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'];

// Only what `bareImports` kept bare: built-ins the bundler leaves alone on its own are not ours to check.
export function keptBareImportsCore(
  io: FileReaderPort,
  dir: string,
  files: string[],
  bareImports: readonly string[]
): string[] {
  const found = new Set<string>();
  for (const file of files.filter(isScript)) {
    // No catch: finalizeSharedOutputs parsed these already; skipping one keeps a stale entry.
    for (const specifier of readBareImports(io, path.join(dir, file), file)) {
      if (bareImports.some(e => matchesName(specifier, e))) found.add(specifier);
    }
  }
  return [...found].sort();
}

// A package's name -> the package.json that declares what its entries import.
export type DependencyRoots = Record<string, { packageJson?: string }>;

// A custom entry names a file and no package, so the nearest package.json above it that declares
// dependencies stands in; a stub such as `{"type":"module"}` declares none.
export function dependencyRootsCore(
  packages: NormalizedSharedDependenciesConfig,
  repo: PackageJsonRepository
): DependencyRoots {
  const declaring = (dir: string): string | undefined => {
    const file = path.join(dir, 'package.json');
    if (repo.exists(file) && dependenciesOf(readPackage(repo, file)).length > 0) return file;
    const parent = path.dirname(dir);
    // An installed package that declares none has none: what is above it is the app's.
    if (parent === dir || path.basename(parent) === 'node_modules') return undefined;
    return declaring(parent);
  };
  return Object.fromEntries(
    Object.entries(packages).map(([name, { packageJson, custom }]) => [
      name,
      { packageJson: packageJson ?? (custom && declaring(path.dirname(custom.file))) },
    ])
  );
}

const readPackage = (repo: PackageJsonRepository, file: string) => {
  try {
    return repo.readJson(file);
  } catch {
    return undefined;
  }
};

const dependenciesOf = (pkgJson: Record<string, object> | undefined): string[] =>
  [...new Set(DEPENDENCY_FIELDS.flatMap(field => Object.keys(pkgJson?.[field] ?? {})))]
    .filter(getPkgFolder)
    .sort();

const contentHash = (io: FileReaderPort & HashPort, file: string): string => {
  try {
    return io.hash('sha256', io.readBytes(file)).hex();
  } catch {
    return 'no access';
  }
};

export interface Dependencies {
  // One `<package> > <dependency>` per install, sorted.
  installed: string[];
  // Every package name on the walk, installed or not.
  names: Set<string>;
  // A package.json that does not parse: what it declares is missing from both.
  unreadable?: string;
}

// The dependencies the entries can inline, as installed now. Copies of one version are numbered in
// the order of the walk, breadth first and by name, so the numbers follow from the tree alone. The
// walk stops at a name in `stopAt`, the ones kept bare: the bundle holds nothing of it.
export function dependenciesCore(
  io: FileReaderPort & HashPort,
  roots: DependencyRoots,
  stopAt: readonly string[],
  repo: PackageJsonRepository
): Dependencies {
  const labels = new Map<string, string>();
  const copies = new Map<string, number>();
  const queue: Array<{ label: string; dir: string; dependencies: string[] }> = [];
  const installed: string[] = [];
  const names = new Set(Object.keys(roots).map(getPkgFolder));
  let unreadable: string | undefined;

  // A pattern such as `@org/*-ui` keeps a package bare but not its subpaths.
  const isKeptBare = (name: string) =>
    stopAt.some(e => matchesName(name, e) && matchesName(`${name}/*`, e));

  const open = (pkgJsonPath: string, name: string, isRoot = false): string => {
    // From the real path: pnpm installs a package's own dependencies next to its store copy.
    const file = io.realpath(pkgJsonPath);
    const known = labels.get(file);
    if (known !== undefined) return known;

    const pkgJson = readPackage(repo, pkgJsonPath);
    if (pkgJson === undefined) unreadable ??= pkgJsonPath;
    const version = pkgJson
      ? `${pkgJson.name ?? name}@${pkgJson.version}`
      : `${name}@unreadable:${contentHash(io, file)}`;
    // The cache key holds a root's version.
    const id = isRoot ? name : version;
    const copy = (copies.get(id) ?? 0) + 1;
    copies.set(id, copy);
    const label = copy === 1 ? id : `${id}#${copy}`;
    labels.set(file, label);
    queue.push({ label, dir: path.dirname(file), dependencies: dependenciesOf(pkgJson) });
    return label;
  };

  for (const name of Object.keys(roots).sort()) {
    const { packageJson } = roots[name]!;
    if (packageJson) open(packageJson, name, true);
  }
  for (const { label, dir, dependencies } of queue) {
    for (const name of dependencies) {
      if (isKeptBare(name)) continue;
      names.add(name);
      const found = repo.findDepPackageJson(name, dir);
      installed.push(`${label} > ${found ? open(found, name) : `${name}@missing`}`);
    }
  }
  return { installed: installed.sort(), names, unreadable };
}

// Core cannot see what the bundler inlined, so another version of a dependency it can inline is a
// miss, and so is a name newly in `bareImports` that the entries can reach. `dependencies`
// walks up to the names it gets.
export function staleCacheReason(
  metadata: CacheMetadata,
  bareImports: readonly string[],
  dependencies: (stopAt: readonly string[]) => Dependencies,
  expectsAdapterData = false
): string | undefined {
  if (expectsAdapterData && !('adapterData' in metadata)) {
    return "it holds no data from the adapter's cacheData";
  }

  const dropped = metadata.keptBareImports.find(s => !bareImports.some(e => matchesName(s, e)));
  if (dropped) return `it imports '${dropped}', which is no longer kept bare`;

  const before = metadata.installedDependencies;
  const now = dependencies(metadata.loadedForNames ? [] : metadata.builtBareImports).installed;
  const longest = now.length < before.length ? before : now;
  const at = longest.findIndex((_, i) => now[i] !== before[i]);
  if (at >= 0) return `its installed dependencies changed: ${now[at] ?? before[at]}`;

  const built = new Set(metadata.builtBareImports);
  const added = bareImports.filter(e => !built.has(e));
  if (added.length === 0) return undefined;

  const { names, unreadable } = dependencies([]);
  if (unreadable) return `${unreadable} could not be read`;
  const inlined = added.find(e => names.has(getPkgFolder(e)));
  return inlined ? `'${inlined}' is now kept bare and may be inlined in it` : undefined;
}
