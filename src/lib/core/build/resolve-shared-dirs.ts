import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { FileReaderPort, StatInfo } from '../../domain/utils/io-port.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { isOutsideNodeModules, isUnderDir, toPosix } from '../../utils/path-patterns.js';
import { canonicalPaths } from './select-islands.js';

interface SharedDir {
  name: string;
  realDir: string;
  // Outside every node_modules: a linked checkout or a package placed with `packageJson`.
  isLinkedCheckout: boolean;
}

function resolvePackages(
  shared: Record<string, { packageJson?: string }>,
  io: FileReaderPort
): SharedDir[] {
  const out: SharedDir[] = [];
  for (const [name, { packageJson }] of Object.entries(shared)) {
    if (!packageJson) continue;
    const pkgDir = path.dirname(packageJson);
    const realDir = toPosix(io.realpath(pkgDir));
    // pnpm's default linker symlinks every dep into node_modules/.pnpm, so a link proves nothing.
    out.push({ name, realDir, isLinkedCheckout: isOutsideNodeModules(realDir) });
  }
  return out;
}

export function resolveSharedPackageDirs(
  config: NormalizedFederationConfig,
  io: FileReaderPort
): Map<string, string> {
  return new Map(resolvePackages(config.shared, io).map(e => [e.name, e.realDir]));
}

/**
 * The real folders of shared packages outside every node_modules: npm-linked, or placed with
 * `packageJson`. The adapter decides whether to watch them.
 */
export function linkedSharedDirs(config: NormalizedFederationConfig): string[] {
  return linkedSharedDirsCore(config, nodeIo);
}

export function linkedSharedDirsCore(
  config: NormalizedFederationConfig,
  io: FileReaderPort
): string[] {
  const packages = resolvePackages(config.shared, io);
  return [...new Set(packages.filter(e => e.isLinkedCheckout).map(e => e.realDir))];
}

/**
 * The folder of each published mapping's entry file. Watch it beside `fb.inputs`: it covers files
 * added to a library after the last build, but not what the library imports from elsewhere. An
 * entry high up, such as `src/index.ts`, takes in that whole folder. Watch these natively, not
 * polled: they are source trees, and core's watcher follows a built one that is replaced.
 */
export function sharedMappingDirs(config: NormalizedFederationConfig): string[] {
  const dirs = Object.values(config.sharedMappings)
    .flatMap(pkg => Object.values(pkg.entryPoints))
    .map(entryPoint => toPosix(path.dirname(entryPoint)))
    .filter(isOutsideNodeModules);
  return [...new Set(dirs)];
}

function maxMtime(io: FileReaderPort, dir: string): number {
  let max = 0;
  const bump = (s: StatInfo | null) => {
    if (s && s.mtimeMs > max) max = s.mtimeMs;
  };
  const walk = (d: string) => {
    for (const name of io.readDir(d)) {
      const full = path.join(d, name);
      const entry = io.stat(full);
      if (entry?.isSymbolicLink) {
        // isDirectory follows links, so walking a linked dir could leave the package or loop.
        if (!io.isDirectory(full)) bump(io.stat(io.realpath(full)));
        continue;
      }
      if (io.isDirectory(full)) walk(full);
      else bump(entry);
    }
  };
  walk(dir);
  return max;
}

// '' for a package inside node_modules: its version tells a change. Also for packages the adapter does
// not watch: that only decides whether an edit is noticed live.
export function linkedContentSignals(
  shared: Record<string, { packageJson?: string }>,
  io: FileReaderPort
): Record<string, string> {
  const linked = new Map(
    resolvePackages(shared, io)
      .filter(e => e.isLinkedCheckout)
      .map(e => [e.name, e.realDir])
  );
  return Object.fromEntries(
    Object.keys(shared).map(name => {
      const dir = linked.get(name);
      return [name, dir === undefined ? '' : String(maxMtime(io, dir))];
    })
  );
}

export function affectedSharedKeys(
  modifiedFiles: readonly string[],
  dirs: Map<string, string>,
  io: FileReaderPort
): Set<string> {
  const affected = new Set<string>();
  if (modifiedFiles.length === 0 || dirs.size === 0) return affected;

  const { canonicalDir } = canonicalPaths(io);
  const files = modifiedFiles.map(canonicalDir);

  for (const [key, dir] of dirs) {
    const canonical = canonicalDir(dir);
    if (files.some(f => isUnderDir(f, canonical))) affected.add(key);
  }
  return affected;
}
