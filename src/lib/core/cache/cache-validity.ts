import * as path from 'path';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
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

export interface InlinableDependencies {
  names: ReadonlySet<string>;
  // '<package>@<version> > <dependency>@<version>', sorted.
  installed: string[];
}

// What the entries declare a dependency on, directly or transitively, as installed now. The walk
// stops at a name `bareImports` keeps bare: the bundle holds nothing of it.
export function inlinableDependenciesCore(
  io: FileReaderPort,
  roots: Record<string, { packageJson?: string }>,
  bareImports: readonly string[],
  repo: PackageJsonRepository
): InlinableDependencies {
  const names = new Set<string>();
  const installed = new Set<string>();
  const ids = new Map<string, string>();
  const queue: Array<{ id: string; dir: string; dependencies: string[] }> = [];

  const open = (name: string, pkgJsonPath: string | null | undefined): string => {
    names.add(name);
    if (!pkgJsonPath) return `${name}@missing`;

    // From the real path: pnpm installs a package's own dependencies next to its store copy.
    const file = io.realpath(pkgJsonPath);
    const known = ids.get(file);
    if (known !== undefined) return known;

    const pkgJson = repo.readJson(pkgJsonPath);
    const id = `${pkgJson.name ?? name}@${pkgJson.version}`;
    ids.set(file, id);
    queue.push({
      id,
      dir: path.dirname(file),
      dependencies: DEPENDENCY_FIELDS.flatMap(field => Object.keys(pkgJson[field] ?? {})),
    });
    return id;
  };

  for (const [name, { packageJson }] of Object.entries(roots)) {
    open(getPkgFolder(name), packageJson);
  }
  while (queue.length > 0) {
    const { id, dir, dependencies } = queue.pop()!;
    for (const name of dependencies) {
      if (bareImports.some(e => matchesName(name, e))) continue;
      installed.add(`${id} > ${open(name, repo.findDepPackageJson(name, dir))}`);
    }
  }
  return { names, installed: [...installed].sort() };
}

// Core cannot see what the bundler inlined, so a name newly in `bareImports` or another installed
// version the entries can reach is a miss. `dependencies` walks with the names the entry was built
// against.
export function staleCacheReason(
  metadata: CacheMetadata,
  bareImports: readonly string[],
  dependencies: (builtBareImports: readonly string[]) => InlinableDependencies,
  expectsAdapterData = false
): string | undefined {
  const { builtBareImports, keptBareImports, installedDependencies } = metadata;
  if (!installedDependencies) return 'it does not record its installed dependencies';
  if (expectsAdapterData && !('adapterData' in metadata)) {
    return "it holds no data from the adapter's cacheData";
  }

  const dropped = keptBareImports.find(s => !bareImports.some(e => matchesName(s, e)));
  if (dropped) return `it imports '${dropped}', which is no longer kept bare`;

  let current: InlinableDependencies;
  try {
    current = dependencies(builtBareImports);
  } catch (e) {
    return `its dependencies could not be read: ${(e as Error).message}`;
  }

  const built = new Set(installedDependencies);
  const now = new Set(current.installed);
  const changed =
    current.installed.find(d => !built.has(d)) ?? installedDependencies.find(d => !now.has(d));
  if (changed) return `its installed dependencies changed: ${changed}`;

  const known = new Set(builtBareImports);
  const inlined = bareImports.find(e => !known.has(e) && current.names.has(getPkgFolder(e)));
  return inlined ? `'${inlined}' is now kept bare and may be inlined in it` : undefined;
}
