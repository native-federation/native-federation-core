import type {
  NormalizedDependencyConfig,
  NormalizedSecondaries,
  NormalizedSharedDependenciesConfig,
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

// The package half of what the walk reached: each bare specifier, with the first file or package
// folder (workspace-relative) that imports it. An entry published unreached is not in `reached`.
export interface Discovery {
  reached: ReadonlySet<string>;
  importers: ReadonlyMap<string, string>;
}

export type SecondariesByPackage = Readonly<Record<string, NormalizedSecondaries>>;

interface SharedScope {
  externals: readonly string[];
  shared: NormalizedSharedDependenciesConfig;
  secondaries: SecondariesByPackage;
}

// see docs/architecture/shared-packages.md
export function classify(
  specifier: string,
  { externals, shared, secondaries }: SharedScope
): 'external' | 'custom' | 'package' | 'inline' {
  if (externals.some(pattern => matchesName(specifier, pattern))) return 'external';
  if (shared[specifier]?.packageInfo) return 'custom';
  if (shared[specifier] || secondaries[inferPackageFromSecondary(specifier)]) return 'package';
  return 'inline';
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
export function alwaysPublished(
  shared: Readonly<Record<string, { prune?: false }>>,
  secondaries: SecondariesByPackage
): string[] {
  return Object.entries(shared)
    .filter(([key, cfg]) => {
      if (cfg.prune === false) return true;
      const policy = secondaries[inferPackageFromSecondary(key)];
      return !!policy && matchesAny(subpathOf(key), policy.include);
    })
    .map(([key]) => key);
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

// The listed entries the policy keeps, then each reached entry point of a shared package that
// normalize did not list, in the order their packages are listed.
export function publishedPackages(
  { reached, importers }: Discovery,
  shared: NormalizedSharedDependenciesConfig,
  secondaries: SecondariesByPackage,
  { repo, externals, skip }: PublishContext
): PublishedPackages {
  const scope: SharedScope = { externals, shared, secondaries };
  const reachedPackages = new Set([...reached].map(inferPackageFromSecondary));
  const unpublished: Record<string, Unpublished> = {};
  const importerOf = (specifier: string) => importers.get(specifier) ?? '';

  const kept = new Map<string, NormalizedDependencyConfig>();
  for (const [key, cfg] of Object.entries(shared)) {
    if (cfg.packageInfo) {
      if (reached.has(key) || cfg.prune === false) kept.set(key, cfg);
      continue;
    }
    const pkg = inferPackageFromSecondary(key);
    const policy = secondaries[pkg] ?? DEFAULT_SECONDARIES;
    const entry = reached.has(key);
    if (!isPublished(subpathOf(key), policy, { entry, package: reachedPackages.has(pkg) })) {
      continue;
    }
    if (key === pkg && !cfg.packageJson) {
      unpublished[key] = { reason: 'unresolved', importer: importerOf(key) };
      continue;
    }
    // The bundle-failure notice names what was published unreached.
    kept.set(key, entry ? cfg : { ...cfg, prune: false });
  }

  const added = new Map<string, [string, NormalizedDependencyConfig][]>();
  const inlined: string[] = [];
  for (const specifier of [...reached].sort()) {
    if (specifier in shared || isInSkipList(specifier, skip)) continue;
    const kind = classify(specifier, scope);
    if (kind === 'inline') inlined.push(specifier);
    if (kind !== 'package') continue;

    const pkg = inferPackageFromSecondary(specifier);
    const policy = secondaries[pkg]!;
    const owner = Object.entries(shared).find(([key]) => inferPackageFromSecondary(key) === pkg);
    const reason = isExcluded(subpathOf(specifier), policy)
      ? 'excluded'
      : owner
        ? unresolvable(specifier, owner[1], repo)
        : 'unresolved';
    if (reason) {
      unpublished[specifier] = { reason, importer: importerOf(specifier) };
      continue;
    }
    const { prune: _prune, ...cfg } = owner![1];
    added.set(pkg, [...(added.get(pkg) ?? []), [specifier, cfg]]);
  }

  if (inlined.length > 0) {
    logger.verbose(
      `Not shared, so bundled into what imports them: ${inlined.join(', ')}. Declare one in ` +
        'shared to share it.'
    );
  }
  return { shared: inListedOrder(shared, kept, added), unpublished };
}

// An added entry point follows the last listed entry of its package, as a listed one would.
function inListedOrder(
  shared: NormalizedSharedDependenciesConfig,
  kept: ReadonlyMap<string, NormalizedDependencyConfig>,
  added: ReadonlyMap<string, [string, NormalizedDependencyConfig][]>
): NormalizedSharedDependenciesConfig {
  const keys = Object.keys(shared);
  const last = new Map(keys.map(key => [inferPackageFromSecondary(key), key]));
  return Object.fromEntries(
    keys.flatMap(key => [
      ...(kept.has(key) ? [[key, kept.get(key)!] as const] : []),
      ...(last.get(inferPackageFromSecondary(key)) === key
        ? (added.get(inferPackageFromSecondary(key)) ?? [])
        : []),
    ])
  );
}

const DEFAULT_SECONDARIES: NormalizedSecondaries = { prune: true, include: [], exclude: [] };

function unresolvable(
  specifier: string,
  { packageJson, platform }: NormalizedDependencyConfig,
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
