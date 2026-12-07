import type {
  NormalizedSecondaries,
  NormalizedSharedDependenciesConfig,
  NormalizedSharedPackage,
} from '../../domain/config/dependency-config.contract.js';
import type {
  ExportEntry,
  PackageJsonRepository,
} from '../../domain/utils/package-json.contract.js';
import type { PreparedSkipList } from '../../domain/config/skip-list.contract.js';
import type { Unpublished } from '../../domain/core/federation-cache.contract.js';
import { resolveInstalledPackageInfo } from '../../utils/package/entry-point-resolver.js';
import { NOT_EXPORTED, resolveExportsEntry } from '../../utils/package/exports-resolver.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';
import { matchesName, matchesWildcard } from '../../utils/path-patterns.js';
import { isInSkipList } from '../default-skip-list.js';
import { logger } from '../../utils/logger.js';
import { sharedPackage } from '../shared-entries.js';

// The package half of what the walk reached: each bare specifier, with the first file or package
// folder (workspace-relative) that imports it. An entry published unreached is not in `reached`.
export interface Discovery {
  reached: ReadonlySet<string>;
  importers: ReadonlyMap<string, string>;
}

interface SharedScope {
  externals: readonly string[];
  shared: NormalizedSharedDependenciesConfig;
}

// see docs/architecture/shared-packages.md
export function classify(
  specifier: string,
  { externals, shared }: SharedScope
): 'external' | 'custom' | 'package' | 'inline' {
  if (externals.some(pattern => matchesName(specifier, pattern))) return 'external';
  if (sharedPackage(shared, specifier)?.packageInfo) return 'custom';
  const pkg = sharedPackage(shared, inferPackageFromSecondary(specifier));
  return pkg && !pkg.packageInfo ? 'package' : 'inline';
}

// '.' for the package itself, else the path under it without './'.
export function subpathOf(specifier: string): string {
  const pkg = inferPackageFromSecondary(specifier);
  return specifier === pkg ? '.' : specifier.slice(pkg.length + 1);
}

const matchesAny = (subpath: string, patterns: readonly string[]) =>
  patterns.some(pattern => matchesWildcard(subpath, pattern));

const isExcluded = (subpath: string, policy: NormalizedSecondaries) =>
  matchesAny(subpath, policy.exclude);

// `exclude` always wins; an included entry is published unreached, and `prune: false` publishes
// every listed entry of a package something reaches.
export function isPublished(
  subpath: string,
  policy: NormalizedSecondaries,
  reached: { entry: boolean; package: boolean }
): boolean {
  if (isExcluded(subpath, policy)) return false;
  if (reached.entry || matchesAny(subpath, policy.include)) return true;
  return !policy.prune && reached.package;
}

// Published whether or not anything reaches them, so the walk starts from them too.
export function alwaysPublished(shared: NormalizedSharedDependenciesConfig): string[] {
  return Object.values(shared).flatMap(({ entryPoints, secondaries }) =>
    Object.entries(entryPoints)
      .filter(
        ([key, entry]) => entry.prune === false || matchesAny(subpathOf(key), secondaries.include)
      )
      .map(([key]) => key)
  );
}

interface PublishContext {
  repo: PackageJsonRepository;
  externals: readonly string[];
  skip: PreparedSkipList;
}

export interface PublishedPackages {
  shared: NormalizedSharedDependenciesConfig;
  unpublished: Record<string, Unpublished>;
}

type EntryPoints = NormalizedSharedPackage['entryPoints'];

// The listed entries the policy keeps, then each reached entry point of a shared package that
// normalize did not list, after its package's listed ones. A reached package keeps its record
// when none of its entry points is published, so it stays bare.
export function publishedPackages(
  { reached, importers }: Discovery,
  shared: NormalizedSharedDependenciesConfig,
  { repo, externals, skip }: PublishContext
): PublishedPackages {
  const reachedPackages = new Set([...reached].map(inferPackageFromSecondary));
  const listed = new Set(Object.values(shared).flatMap(pkg => Object.keys(pkg.entryPoints)));
  const unpublished: Record<string, Unpublished> = {};
  const importerOf = (specifier: string) => importers.get(specifier) ?? '';
  const published = new Map<string, EntryPoints>();
  const publish = (name: string, specifier: string, entry: EntryPoints[string]) => {
    published.set(name, { ...published.get(name), [specifier]: entry });
  };

  for (const [name, pkg] of Object.entries(shared)) {
    for (const [key, entry] of Object.entries(pkg.entryPoints)) {
      const isReached = reached.has(key);
      if (pkg.packageInfo) {
        if (isReached || entry.prune === false) publish(name, key, entry);
        continue;
      }
      const reachedSoFar = { entry: isReached, package: reachedPackages.has(name) };
      if (!isPublished(subpathOf(key), pkg.secondaries, reachedSoFar)) continue;
      if (key === name && !pkg.packageJson) {
        unpublished[key] = { reason: 'unresolved', importer: importerOf(key) };
        continue;
      }
      // The bundle-failure notice names what was published unreached.
      publish(name, key, isReached ? entry : { ...entry, prune: false });
    }
  }

  const inlined: string[] = [];
  for (const specifier of [...reached].sort()) {
    if (listed.has(specifier) || isInSkipList(specifier, skip)) continue;
    const kind = classify(specifier, { externals, shared });
    if (kind === 'inline') inlined.push(specifier);
    if (kind !== 'package') continue;

    const name = inferPackageFromSecondary(specifier);
    const pkg = shared[name]!;
    const reason = isExcluded(subpathOf(specifier), pkg.secondaries)
      ? 'excluded'
      : unresolvable(specifier, pkg, repo);
    if (reason) {
      unpublished[specifier] = { reason, importer: importerOf(specifier) };
      continue;
    }
    publish(name, specifier, {});
  }

  if (inlined.length > 0) {
    logger.verbose(
      `Not shared, so bundled into what imports them: ${inlined.join(', ')}. Declare one in ` +
        'shared to share it.'
    );
  }
  return {
    shared: Object.fromEntries(
      Object.entries(shared).flatMap(([name, pkg]) => {
        const entryPoints = published.get(name);
        if (!entryPoints && (pkg.packageInfo || !reachedPackages.has(name))) return [];
        return [[name, { ...pkg, entryPoints: entryPoints ?? {} }]];
      })
    ),
    unpublished,
  };
}

function unresolvable(
  specifier: string,
  { packageJson, platform }: NormalizedSharedPackage,
  repo: PackageJsonRepository
): Unpublished['reason'] | null {
  if (!packageJson) return 'unresolved';
  // Node refuses a subpath an `exports` map leaves out, whatever files the folder holds.
  const { exports } = repo.readJson(packageJson) as { exports?: ExportEntry };
  if (exports && resolveExportsEntry(exports, `./${subpathOf(specifier)}`) === undefined) {
    return 'unexported';
  }
  const info = resolveInstalledPackageInfo(repo, specifier, packageJson, platform);
  if (info === NOT_EXPORTED) return 'unexported';
  return info ? null : 'unresolved';
}
