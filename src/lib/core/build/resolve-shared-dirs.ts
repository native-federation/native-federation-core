import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { SharedEntry } from '../../domain/config/dependency-config.contract.js';
import type { FileReaderPort, StatInfo } from '../../domain/utils/io-port.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { isOutsideNodeModules, isUnderDir, toPosix } from '../../utils/path-patterns.js';
import { mappingEntries } from '../../config/mapping-utils.js';
import { sharedEntries } from '../../config/shared-entries.js';

interface SharedDir {
  key: string;
  /** realpath'd package directory (symlink resolved to its dev checkout). */
  realDir: string;
  // Outside every node_modules: a linked checkout or a package placed with `packageJson`.
  isLinkedCheckout: boolean;
}

function resolveEntries(shared: Record<string, SharedEntry>, io: FileReaderPort): SharedDir[] {
  const out: SharedDir[] = [];
  for (const [key, { packageJson }] of Object.entries(shared)) {
    if (!packageJson) continue;
    const pkgDir = path.dirname(packageJson);
    const realDir = toPosix(io.realpath(pkgDir));
    // pnpm's default linker symlinks every dep into node_modules/.pnpm, so a link proves nothing.
    out.push({ key, realDir, isLinkedCheckout: isOutsideNodeModules(realDir) });
  }
  return out;
}

/** Each shared entry point → its realpath'd package dir, so watcher, checksum, and
 *  file-mapping agree on one identity for symlinked (npm-linked) deps. */
export function resolveSharedPackageDirs(
  config: NormalizedFederationConfig,
  io: FileReaderPort = nodeIo
): Map<string, string> {
  const entries = resolveEntries(sharedEntries(config.shared), io);
  return new Map(entries.map(e => [e.key, e.realDir]));
}

/** Realpath'd dirs of shared packages outside every node_modules — the bounded watch set.
 *  Deduped, since secondaries share a package dir. The adapter decides whether to watch them. */
export function linkedSharedDirs(config: NormalizedFederationConfig): string[] {
  return linkedSharedDirsCore(config, nodeIo);
}

export function linkedSharedDirsCore(
  config: NormalizedFederationConfig,
  io: FileReaderPort
): string[] {
  const entries = resolveEntries(sharedEntries(config.shared), io);
  return [...new Set(entries.filter(e => e.isLinkedCheckout).map(e => e.realDir))];
}

/**
 * Source directories of the workspace libs in `config.sharedMappings` — the watch set
 * for mappings, derived from config alone rather than from a bundler cache.
 *
 * Coarser than the inputs a build actually compiled, and deliberately so: it covers
 * files added to a lib after the last build, which a compiled-inputs watch set cannot
 * know about yet. It does not follow imports out of the lib, so an adapter that can
 * enumerate its build inputs should watch both. See angular-adapter#94.
 *
 * How coarse is the caller's to bound: an entry point that is not a lib barrel widens the
 * watch to whatever directory it sits in (`'@app/env': ['src/environments/environment.ts']`
 * to that folder, `'@shared': ['src/index.ts']` to all of `src`), and with `sharedMappings`
 * unset every tsconfig path becomes a mapping. Watch these natively rather than polled —
 * they are source trees, not the dist output `linkedSharedDirs` exists for.
 */
export function sharedMappingDirs(config: NormalizedFederationConfig): string[] {
  const dirs = mappingEntries(config.sharedMappings)
    .map(({ entryPoint }) => toPosix(path.dirname(entryPoint)))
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
      // stat is lstat-based, so this reports the link itself, not its target.
      const entry = io.stat(full);
      if (entry?.isSymbolicLink) {
        // Never descend a linked dir: io.isDirectory follows links, so the walk would
        // wander out of the package (pnpm's store, a workspace sibling) or back at an
        // ancestor. A linked file still follows, so editing the real file moves the signal.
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

/** Per-key content signal (max mtime of the resolved dir) for linked checkouts only.
 *  Registry deps get no signal, keeping their checksum version-only. (Every key is
 *  still resolved: telling them apart requires the realpath.)
 *  Not gated on whether the adapter watches linked deps: that decides whether an edit is
 *  noticed live, never whether the next build is correct. */
export function linkedContentSignals(
  shared: Record<string, SharedEntry>,
  io: FileReaderPort = nodeIo
): Record<string, string> {
  const signals: Record<string, string> = {};
  // Secondaries resolve to one dir and each walk is a full recursive stat, so do it once.
  const byDir = new Map<string, string>();
  for (const entry of resolveEntries(shared, io)) {
    if (!entry.isLinkedCheckout) continue;
    let signal = byDir.get(entry.realDir);
    if (signal === undefined) {
      signal = String(maxMtime(io, entry.realDir));
      byDir.set(entry.realDir, signal);
    }
    signals[entry.key] = signal;
  }
  return signals;
}

/** Shared entry points whose package directory contains at least one modified file. */
export function affectedSharedKeys(
  modifiedFiles: readonly string[],
  dirs: Map<string, string>,
  io: FileReaderPort = nodeIo
): Set<string> {
  const affected = new Set<string>();
  if (modifiedFiles.length === 0 || dirs.size === 0) return affected;

  const realFiles = modifiedFiles.map(f => toPosix(io.realpath(f)));

  for (const [key, dir] of dirs) {
    if (realFiles.some(f => isUnderDir(f, dir))) affected.add(key);
  }
  return affected;
}
