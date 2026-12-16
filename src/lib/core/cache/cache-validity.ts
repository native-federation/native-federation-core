import * as path from 'path';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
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

export interface InlinableDependencies {
  names: ReadonlySet<string>;
  // '<package>@<version> > <dependency>@<version>', sorted.
  installed: string[];
}

// What the entries declare a dependency on, directly or transitively, as installed now. The walk
// stops at a name `external` keeps bare: the bundle holds nothing of it.
export function inlinableDependenciesCore(
  io: FileReaderPort,
  roots: string[],
  folder: string,
  external: readonly string[],
  repo: PackageJsonRepository
): InlinableDependencies {
  const names = new Set<string>();
  const installed = new Set<string>();
  const ids = new Map<string, string>();
  const queue: Array<{ id: string; dir: string; dependencies: string[] }> = [];

  const open = (name: string, from: string): string => {
    names.add(name);
    const pkgJsonPath = repo.findDepPackageJson(name, from);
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

  for (const root of roots) open(getPkgFolder(root), folder);
  while (queue.length > 0) {
    const { id, dir, dependencies } = queue.pop()!;
    for (const name of dependencies) {
      if (external.some(e => matchesExternal(name, e))) continue;
      installed.add(`${id} > ${open(name, dir)}`);
    }
  }
  return { names, installed: [...installed].sort() };
}

// Core cannot see what the bundler inlined, so a new external or another installed version the
// entries can reach is a miss. `dependencies` walks with the externals the entry was built against.
export function staleCacheReason(
  metadata: CacheMetadata,
  external: readonly string[],
  dependencies: (builtExternals: readonly string[]) => InlinableDependencies,
  expectsAdapterData = false
): string | undefined {
  const { builtExternals, externalImports, installedDependencies } = metadata;
  if (!builtExternals || !externalImports || !installedDependencies) {
    return 'it does not record what it was built against';
  }
  if (expectsAdapterData && !('adapterData' in metadata)) {
    return "it holds no data from the adapter's cacheData";
  }

  const dropped = externalImports.find(s => !external.some(e => matchesExternal(s, e)));
  if (dropped) return `it imports '${dropped}', which is no longer external`;

  let current: InlinableDependencies;
  try {
    current = dependencies(builtExternals);
  } catch (e) {
    return `its dependencies could not be read: ${(e as Error).message}`;
  }

  const built = new Set(installedDependencies);
  const now = new Set(current.installed);
  const changed =
    current.installed.find(d => !built.has(d)) ?? installedDependencies.find(d => !now.has(d));
  if (changed) return `its installed dependencies changed: ${changed}`;

  const known = new Set(builtExternals);
  const inlined = external.find(e => !known.has(e) && current.names.has(getPkgFolder(e)));
  return inlined ? `'${inlined}' is now external and may be inlined in it` : undefined;
}
