import * as path from 'path';
import type {
  BuiltBundle,
  FederationCache,
  ResettableMappingResolver,
} from '../../domain/core/federation-cache.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { toPosix } from '../../utils/path-patterns.js';
import { realDirCore, realPathCore } from '../../utils/real-dir.js';
import { addPendingFiles } from '../cache/federation-cache.js';

export interface SelectionPaths {
  // One spelling for paths that name the same file: symlinks resolved, case folded.
  canonicalFile(file: string): string;
  canonicalDir(dir: string): string;
  // The mapping bundles whose package folder holds the file.
  mappingsContaining(file: string): readonly string[];
  // Created since the last run, or not known to be older.
  isNew(file: string): boolean;
  exists(file: string): boolean;
}

// Which mapping and exposed bundles a rebuild builds; see docs/architecture/file-watcher.md.
export function selectBundles(
  bundles: readonly string[],
  built: Readonly<Record<string, BuiltBundle>>,
  unfinished: readonly string[],
  flipped: ReadonlySet<string>,
  modifiedFiles: readonly string[],
  paths: SelectionPaths
): ReadonlySet<string> | 'all' {
  if (modifiedFiles.length === 0 || bundles.some(bundle => !built[bundle])) return 'all';
  const records = bundles.map(bundle => ({ bundle, ...built[bundle]! }));
  const selected = new Set([...unfinished, ...flipped].filter(bundle => bundles.includes(bundle)));

  const changed = new Set(modifiedFiles.map(toPosix));
  const read = new Set<string>();
  for (const { bundle, inputs } of records) {
    for (const input of inputs.map(toPosix)) {
      read.add(input);
      if (changed.has(input)) selected.add(bundle);
    }
  }

  const unread = modifiedFiles.filter(file => !read.has(toPosix(file)));
  if (unread.length === 0) return selected;
  const canonical = records.map(({ bundle, inputs, decisions }) => ({
    bundle,
    inputs: inputs.map(paths.canonicalFile),
    targets: Object.keys(decisions).map(key => paths.canonicalFile(key.split('\0')[1]!)),
  }));
  const under = (file: string, dir: string) => file === dir || file.startsWith(`${dir}/`);

  for (const file of unread) {
    if (!paths.exists(file)) {
      const gone = paths.canonicalFile(file);
      for (const { bundle, inputs } of canonical) {
        if (inputs.some(input => under(input, gone))) selected.add(bundle);
      }
    } else if (paths.isNew(file)) {
      const dir = paths.canonicalDir(path.dirname(file));
      for (const { bundle, inputs, targets } of canonical) {
        if ([...inputs, ...targets].some(read => under(read, dir))) selected.add(bundle);
      }
      for (const bundle of paths.mappingsContaining(file)) selected.add(bundle);
    }
  }
  return selected;
}

// Re-asks every recorded decision in this run's session, before any bundle builds: a bundle whose
// answer changed is selected, and its importer joins the bundle's modifiedFiles.
export function reaskDecisions(
  cache: FederationCache,
  resolver: ResettableMappingResolver,
  bundles: readonly string[]
): Set<string> {
  const flipped = new Set<string>();
  for (const bundle of bundles) {
    for (const [key, answer] of Object.entries(cache.builtBundles?.[bundle]?.decisions ?? {})) {
      const [importer, imported] = key.split('\0') as [string, string];
      if (resolver.decide(imported, importer) === answer) continue;
      flipped.add(bundle);
      addPendingFiles(cache, bundle, [importer]);
    }
  }
  return flipped;
}

// Without core's watcher, every file no bundle read counts as created.
export function selectionPaths(
  io: FileReaderPort,
  plans: ReadonlyArray<{ bundleName: string; entryPoints: ReadonlyArray<{ fileName: string }> }>,
  isNew: (file: string) => boolean = () => true
): SelectionPaths {
  const fold = (p: string) => toPosix(p).toLowerCase();
  const canonicalFile = (file: string) => fold(realDirCore(io, file));
  const canonicalDir = (dir: string) => fold(realPathCore(io, dir));
  let folders: Array<{ bundle: string; dir: string }> | undefined;
  return {
    canonicalFile,
    canonicalDir,
    exists: file => io.exists(file),
    isNew,
    mappingsContaining: file => {
      folders ??= plans.flatMap(plan =>
        plan.entryPoints.map(ep => ({
          bundle: plan.bundleName,
          dir: canonicalDir(path.dirname(ep.fileName)),
        }))
      );
      const target = canonicalFile(file);
      return [
        ...new Set(
          folders.filter(({ dir }) => target.startsWith(`${dir}/`)).map(({ bundle }) => bundle)
        ),
      ];
    },
  };
}
