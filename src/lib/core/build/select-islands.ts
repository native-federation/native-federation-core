import * as path from 'path';
import type {
  BuiltBundle,
  FederationCache,
  ResettableMappingResolver,
} from '../../domain/core/federation-cache.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { isUnderDir, toPosix } from '../../utils/path-patterns.js';
import { createRealPaths } from '../../utils/real-paths.js';

export type Selection = ReadonlySet<string> | 'all';
type IslandPlan = { bundleName: string; entryPoints: ReadonlyArray<{ fileName: string }> };

// One spelling for paths that name the same file: symlinks resolved, case folded.
export interface CanonicalPaths {
  canonicalFile(file: string): string;
  canonicalDir(dir: string): string;
}

export interface SelectionPaths extends CanonicalPaths {
  // The islands with an entry point in a folder that holds the file.
  islandsContaining(file: string): ReadonlySet<string>;
  // Created since the last run, as core's watcher saw it.
  isNew?(file: string): boolean;
  exists(file: string): boolean;
}

// `flipped`: the importers whose recorded answer changed, by island. See
// docs/architecture/file-watcher.md.
export function selectIslands(
  cache: FederationCache,
  resolver: ResettableMappingResolver | undefined,
  islands: readonly string[],
  modifiedFiles: readonly string[] | undefined,
  paths: SelectionPaths
): { selection: Selection; tableKey: string; flipped: Map<string, string[]> } {
  const tableKey = resolver?.tableKey() ?? '';
  const built = cache.builtBundles ?? {};
  // Re-asked on a run that builds all too, so a flipped importer still reaches its island.
  const flipped =
    modifiedFiles && resolver
      ? reaskDecisions(built, resolver, islands)
      : new Map<string, string[]>();
  if (
    !modifiedFiles ||
    cache.mappingTableKey !== tableKey ||
    islands.some(island => !built[island])
  ) {
    return { selection: 'all', tableKey, flipped };
  }

  const reaches = reachOf(islands, built, paths, cache.knownFiles);
  const selected = new Set(
    [...(cache.unfinished ?? []), ...flipped.keys()].filter(island => islands.includes(island))
  );
  for (const island of islands) {
    if (cache.pendingFiles?.[island]?.some(file => reaches(file).has(island))) selected.add(island);
  }
  return { selection: selected, tableKey, flipped };
}

// See "Edited, created or deleted" in docs/architecture/file-watcher.md.
function reachOf(
  islands: readonly string[],
  built: Readonly<Record<string, BuiltBundle>>,
  paths: SelectionPaths,
  known: ReadonlyMap<string, boolean> | undefined
): (file: string) => ReadonlySet<string> {
  const records = islands.map(island => {
    const { canonicalInputs, decisions } = built[island]!;
    let targets: string[] | undefined;
    const targetsOf = () =>
      (targets ??= Object.values(decisions).flatMap(answers =>
        Object.keys(answers).map(paths.canonicalFile)
      ));
    return { island, inputs: canonicalInputs, targetsOf };
  });
  const readers = new Map<string, string[]>();
  for (const { island, inputs } of records) {
    for (const input of inputs) readers.set(input, (readers.get(input) ?? []).concat(island));
  }

  const classify = (file: string): ReadonlySet<string> => {
    const real = paths.canonicalFile(file);
    if (!paths.exists(file)) {
      const gone = records.filter(({ inputs }) => hasPathUnder(inputs, real));
      return new Set(gone.map(({ island }) => island));
    }
    const direct = readers.get(real) ?? [];
    const created = paths.isNew
      ? paths.isNew(file)
      : direct.length === 0 || known?.get(real) === false;
    if (!created) return new Set(direct);
    const dir = paths.canonicalDir(path.dirname(path.resolve(file)));
    const near = records.filter(
      ({ inputs, targetsOf }) =>
        hasPathUnder(inputs, dir) || targetsOf().some(t => isUnderDir(t, dir))
    );
    const reached = new Set([...direct, ...near.map(({ island }) => island)]);
    for (const island of paths.islandsContaining(file)) reached.add(island);
    return reached;
  };

  const memo = new Map<string, ReadonlySet<string>>();
  return file => {
    let reached = memo.get(file);
    if (!reached) memo.set(file, (reached = classify(file)));
    return reached;
  };
}

// Asks quietly: only a bundler's own calls warn.
export function reaskDecisions(
  built: Readonly<Record<string, BuiltBundle>>,
  resolver: ResettableMappingResolver,
  islands: readonly string[]
): Map<string, string[]> {
  const flipped = new Map<string, string[]>();
  for (const island of islands) {
    for (const [importer, answers] of Object.entries(built[island]?.decisions ?? {})) {
      const changed = Object.entries(answers).some(
        ([imported, answer]) => resolver.decide(imported, importer, true) !== answer
      );
      if (changed) flipped.set(island, (flipped.get(island) ?? []).concat(importer));
    }
  }
  return flipped;
}

function hasPathUnder(sorted: readonly string[], dir: string): boolean {
  const prefix = `${dir.replace(/\/+$/, '')}/`;
  return (
    sorted[lowerBound(sorted, dir)] === dir ||
    !!sorted[lowerBound(sorted, prefix)]?.startsWith(prefix)
  );
}

function lowerBound(sorted: readonly string[], value: string): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sorted[mid]! < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function canonicalPaths(io: FileReaderPort): CanonicalPaths {
  const real = createRealPaths(io);
  const fold = (p: string) => toPosix(p).toLowerCase();
  return {
    canonicalFile: file => fold(real.file(file)),
    canonicalDir: dir => fold(real.dir(dir)),
  };
}

export function selectionPaths(
  io: FileReaderPort,
  { canonicalFile, canonicalDir }: CanonicalPaths,
  plans: readonly IslandPlan[],
  isNew?: (file: string) => boolean
): SelectionPaths {
  let folders: Array<{ island: string; dir: string }> | undefined;
  return {
    canonicalFile,
    canonicalDir,
    exists: file => io.exists(file),
    isNew,
    islandsContaining: file => {
      folders ??= plans.flatMap(plan =>
        plan.entryPoints.map(ep => ({
          island: plan.bundleName,
          dir: canonicalDir(path.dirname(ep.fileName)),
        }))
      );
      const target = canonicalFile(file);
      return new Set(
        folders.filter(({ dir }) => isUnderDir(target, dir)).map(({ island }) => island)
      );
    },
  };
}
