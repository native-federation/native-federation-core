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

// Every package the entries declare a dependency on, directly or transitively.
export function dependencyClosureCore(
  io: FileReaderPort,
  roots: Record<string, { packageJson?: string }>,
  repo: PackageJsonRepository
): Set<string> {
  const names = new Set<string>();
  const visited = new Set<string>();
  const queue: Array<{ name: string; from?: string; packageJson?: string }> = Object.entries(
    roots
  ).map(([name, { packageJson }]) => ({ name: getPkgFolder(name), packageJson }));

  while (queue.length > 0) {
    const { name, from, packageJson } = queue.pop()!;
    names.add(name);
    const pkgJsonPath = packageJson ?? (from ? repo.findDepPackageJson(name, from) : null);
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

// Core cannot see what the bundler inlined, so a name newly in `bareImports` that the entries can
// reach is a miss.
export function staleCacheReason(
  metadata: CacheMetadata,
  bareImports: readonly string[],
  reachable: () => Set<string>,
  expectsAdapterData = false
): string | undefined {
  if (expectsAdapterData && !('adapterData' in metadata)) {
    return "it holds no data from the adapter's cacheData";
  }

  const dropped = metadata.keptBareImports.find(s => !bareImports.some(e => matchesName(s, e)));
  if (dropped) return `it imports '${dropped}', which is no longer kept bare`;

  const built = new Set(metadata.builtBareImports);
  const added = bareImports.filter(e => !built.has(e));
  if (added.length === 0) return undefined;

  let packages: Set<string>;
  try {
    packages = reachable();
  } catch (e) {
    return `its dependencies could not be read: ${(e as Error).message}`;
  }
  const inlined = added.find(e => packages.has(getPkgFolder(e)));
  return inlined ? `'${inlined}' is now kept bare and may be inlined in it` : undefined;
}
