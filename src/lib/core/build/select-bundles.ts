import * as path from 'path';
import type {
  BuiltBundle,
  FederationCache,
  ResettableMappingResolver,
} from '../../domain/core/federation-cache.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { isUnderDir, toPosix } from '../../utils/path-patterns.js';
import { realPathCore } from '../../utils/real-dir.js';
import { addPendingFiles, parseDecisionKey } from '../cache/federation-cache.js';
import { EXPOSED_BUNDLE } from './mapping-bundle-plan.js';

type SelectionPlan = { bundleName: string; entryPoints: ReadonlyArray<{ fileName: string }> };
type Selection = ReadonlySet<string> | 'all';

// A selective rebuild needs every bundle's record; a changed mapping table rebuilds all. A full
// build (no modifiedFiles) builds all and re-asks nothing.
export function selectRebuild(
  io: FileReaderPort,
  cache: FederationCache,
  resolver: ResettableMappingResolver | undefined,
  plans: readonly SelectionPlan[],
  modifiedFiles: readonly string[] | undefined,
  isNew?: (file: string) => boolean
): { selection: Selection; tableKey: string } {
  const tableKey = resolver?.tableKey() ?? '';
  if (!modifiedFiles) return { selection: 'all', tableKey };
  const bundles = [...plans.map(plan => plan.bundleName), EXPOSED_BUNDLE];
  const built = cache.builtBundles ?? {};
  const flipped = resolver ? reaskDecisions(built, resolver, bundles) : new Map<string, string[]>();
  // Before the table check, so a flipped importer reaches its bundle on a run that builds all too.
  for (const [bundle, importers] of flipped) addPendingFiles(cache, bundle, importers);
  if (cache.mappingTableKey !== tableKey) return { selection: 'all', tableKey };
  const selection = selectBundles(
    bundles,
    built,
    cache.unfinished ?? [],
    new Set(flipped.keys()),
    modifiedFiles.length === 0 ? [] : (cache.unselected ?? []),
    selectionPaths(io, plans, isNew)
  );
  return { selection, tableKey };
}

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
    targets: Object.keys(decisions).map(key => paths.canonicalFile(parseDecisionKey(key).imported)),
  }));

  for (const file of unread) {
    if (!paths.exists(file)) {
      const gone = paths.canonicalFile(file);
      for (const { bundle, inputs } of canonical) {
        if (inputs.some(input => isUnderDir(input, gone))) selected.add(bundle);
      }
    } else if (paths.isNew(file)) {
      const dir = paths.canonicalDir(path.dirname(file));
      for (const { bundle, inputs, targets } of canonical) {
        if ([...inputs, ...targets].some(read => isUnderDir(read, dir))) selected.add(bundle);
      }
      for (const bundle of paths.mappingsContaining(file)) selected.add(bundle);
    }
  }
  return selected;
}

// Re-asks every recorded decision in this run's session, before any bundle builds: the importers
// whose answer changed, by bundle.
export function reaskDecisions(
  built: Readonly<Record<string, BuiltBundle>>,
  resolver: ResettableMappingResolver,
  bundles: readonly string[]
): Map<string, string[]> {
  const flipped = new Map<string, string[]>();
  for (const bundle of bundles) {
    for (const [key, answer] of Object.entries(built[bundle]?.decisions ?? {})) {
      const { importer, imported } = parseDecisionKey(key);
      if (resolver.decide(imported, importer) === answer) continue;
      flipped.set(bundle, [...(flipped.get(bundle) ?? []), importer]);
    }
  }
  return flipped;
}

// Without core's watcher, every file no bundle read counts as created.
function selectionPaths(
  io: FileReaderPort,
  plans: readonly SelectionPlan[],
  isNew: (file: string) => boolean = () => true
): SelectionPaths {
  const fold = (p: string) => toPosix(p).toLowerCase();
  const realDirs = new Map<string, string>();
  const canonicalDir = (dir: string) => {
    let real = realDirs.get(dir);
    if (real === undefined) realDirs.set(dir, (real = fold(realPathCore(io, dir))));
    return real;
  };
  const canonicalFile = (file: string) =>
    `${canonicalDir(path.dirname(path.resolve(file)))}/${fold(path.basename(file))}`;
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
          folders.filter(({ dir }) => isUnderDir(target, dir)).map(({ bundle }) => bundle)
        ),
      ];
    },
  };
}
