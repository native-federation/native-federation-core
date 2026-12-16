import * as path from 'path';
import type { FileReaderPort, HashPort } from '../../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { getPkgFolder } from '../../utils/io/package-json-repository.js';
import { readBareImports } from '../../utils/bare-specifier.js';
import { matchesExternal } from '../../utils/path-patterns.js';
import { isScript } from '../../utils/script-file.js';
import type { CacheMetadata } from './cache-persistence.js';

const DEPENDENCY_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'];

// Only what `external` kept bare: built-ins the bundler leaves alone on its own are not ours to check.
export function externalImportsCore(
  io: FileReaderPort,
  dir: string,
  files: string[],
  external: readonly string[]
): string[] {
  const found = new Set<string>();
  for (const file of files.filter(isScript)) {
    // No catch: finalizeSharedOutputs parsed these already; skipping one keeps a stale entry.
    for (const specifier of readBareImports(io, path.join(dir, file), file)) {
      if (external.some(e => matchesExternal(specifier, e))) found.add(specifier);
    }
  }
  return [...found].sort();
}

const readPackage = (repo: PackageJsonRepository, file: string) => {
  try {
    return repo.readJson(file);
  } catch {
    return undefined;
  }
};

const dependenciesOf = (pkgJson: Record<string, object> | undefined): string[] =>
  [...new Set(DEPENDENCY_FIELDS.flatMap(field => Object.keys(pkgJson?.[field] ?? {})))].filter(
    getPkgFolder
  );

const contentHash = (io: FileReaderPort & HashPort, file: string): string => {
  try {
    return io.hash('sha256', io.readBytes(file)).hex();
  } catch {
    return 'no access';
  }
};

// The dependencies the entries can inline, as installed now: one `<package> > <dependency>` per
// install, sorted. Copies of one version repeat their edges, so an upgrade under one of them shows.
// The walk stops at an external: the bundle holds nothing of it.
export function installedDependenciesCore(
  io: FileReaderPort & HashPort,
  roots: string[],
  folder: string,
  external: readonly string[],
  repo: PackageJsonRepository
): string[] {
  const labels = new Map<string, string>();
  const queue: Array<{ label: string; dir: string; dependencies: string[] }> = [];
  const edges: string[] = [];

  const open = (pkgJsonPath: string, name: string, isRoot = false): string => {
    // From the real path: pnpm installs a package's own dependencies next to its store copy.
    const file = io.realpath(pkgJsonPath);
    const known = labels.get(file);
    if (known !== undefined) return known;

    const pkgJson = readPackage(repo, pkgJsonPath);
    const version = pkgJson
      ? `${pkgJson.name ?? name}@${pkgJson.version}`
      : `${name}@unreadable:${contentHash(io, file)}`;
    // The cache key holds a root's version.
    const label = isRoot ? name : version;
    labels.set(file, label);
    queue.push({ label, dir: path.dirname(file), dependencies: dependenciesOf(pkgJson) });
    return label;
  };

  for (const name of roots.map(getPkgFolder)) {
    const found = repo.findDepPackageJson(name, folder);
    if (found) open(found, name, true);
  }
  for (const { label, dir, dependencies } of queue) {
    for (const name of dependencies) {
      if (external.some(e => matchesExternal(name, e))) continue;
      const found = repo.findDepPackageJson(name, dir);
      edges.push(`${label} > ${found ? open(found, name) : `${name}@missing`}`);
    }
  }
  return edges.sort();
}

// Every package the entries declare a dependency on, directly or transitively.
export function dependencyClosureCore(
  io: FileReaderPort,
  roots: string[],
  folder: string,
  repo: PackageJsonRepository
): Set<string> {
  const names = new Set<string>();
  const visited = new Set<string>();
  const queue = roots.map(name => ({ name: getPkgFolder(name), from: folder }));

  while (queue.length > 0) {
    const { name, from } = queue.pop()!;
    names.add(name);
    const pkgJsonPath = repo.findDepPackageJson(name, from);
    if (!pkgJsonPath || visited.has(pkgJsonPath)) continue;
    visited.add(pkgJsonPath);

    const pkgJson = repo.readJson(pkgJsonPath);
    // From the real path: pnpm installs a package's own dependencies next to its store copy.
    const dir = path.dirname(io.realpath(pkgJsonPath));
    for (const field of DEPENDENCY_FIELDS) {
      for (const dep of Object.keys(pkgJson?.[field] ?? {})) queue.push({ name: dep, from: dir });
    }
  }
  return names;
}

// Core cannot see what the bundler inlined, so another version of a dependency it can inline is a
// miss, and so is a new external the entries can reach. `installed` takes the externals the entry
// was built against.
export function staleCacheReason(
  metadata: CacheMetadata,
  external: readonly string[],
  installed: (builtExternals: readonly string[]) => string[],
  reachable: () => Set<string>,
  expectsAdapterData = false
): string | undefined {
  if (!metadata.builtExternals || !metadata.externalImports || !metadata.installedDependencies) {
    return 'it does not record what it was built against';
  }
  if (expectsAdapterData && !('adapterData' in metadata)) {
    return "it holds no data from the adapter's cacheData";
  }

  const dropped = metadata.externalImports.find(s => !external.some(e => matchesExternal(s, e)));
  if (dropped) return `it imports '${dropped}', which is no longer external`;

  const before = metadata.installedDependencies;
  const now = installed(metadata.builtExternals);
  const longest = now.length < before.length ? before : now;
  const at = longest.findIndex((_, i) => now[i] !== before[i]);
  if (at >= 0) return `its installed dependencies changed: ${now[at] ?? before[at]}`;

  const built = new Set(metadata.builtExternals);
  const added = external.filter(e => !built.has(e));
  if (added.length === 0) return undefined;

  let packages: Set<string>;
  try {
    packages = reachable();
  } catch (e) {
    return `its dependencies could not be read: ${(e as Error).message}`;
  }
  const inlined = added.find(e => packages.has(getPkgFolder(e)));
  return inlined ? `'${inlined}' is now external and may be inlined in it` : undefined;
}
