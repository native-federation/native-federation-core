import * as path from 'path';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  NormalizedSecondaries,
  SharedEntry,
  SharedEntryConfig,
  NormalizedSharedDependenciesConfig,
  PackagesConfig,
  RecordedPackages,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type { DeclaredFederationConfig } from '../domain/config/federation-config.contract.js';
import { isInSkipList } from './default-skip-list.js';
import { quotedList as listed } from '../utils/format-list.js';
import { readDependencySources } from './dependency-sources.js';
import {
  packageJsonResolver,
  sharePackages,
  type DependencyLookup,
  type PackageJsonOf,
} from './share-utils.js';
import {
  assertDeclared,
  assertWholePackages,
  placesOrDeclares,
  PACKAGE_DEFAULTS,
  withPackageDefaults,
  selectPackages,
  type DeclaredDependencies,
} from './select-packages.js';
import { findPackageJson } from './project-paths.js';
import { removedInV5 } from './migration-guide.js';
import { customEntries } from './custom-dependencies.js';
import { assertNotPlacedMany, placedPackages } from './placed-packages.js';
import { packageSources } from './package-config.js';
import { byPackage } from './shared-entries.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { toPosix } from '../utils/path-patterns.js';
import { listSecondaries, normalizeSecondaries } from './package-secondaries.js';
import { logger } from '../utils/logger.js';
import {
  inferPackageFromSecondary,
  normalizePackageName,
  sharedBundleOf,
} from '../utils/normalize.js';

interface ResolveSharedDeps {
  io: FileReaderPort & GlobPort;
  repo: PackageJsonRepository;
}

type SharedFields = Pick<DeclaredFederationConfig, 'shared' | 'skip' | 'chunks' | 'platform'>;

export interface ResolvedShared {
  shared: NormalizedSharedDependenciesConfig;
  // Package name -> its secondaries, for every package with a key in `shared`.
  secondaries: Record<string, NormalizedSecondaries>;
}

// Read when the build starts: the config only recorded what to read.
export function resolveSharedConfig(
  deps: ResolveSharedDeps,
  declared: SharedFields,
  workspaceRoot: string
): ResolvedShared {
  const shared = declared.shared;
  if (!shared) {
    logger.info('Nothing is shared: the config has no shared.');
    return { shared: {}, secondaries: {} };
  }
  assertSharedShape(shared);

  const { record, packageJsonOf, configs } = readPackages(
    deps,
    shared.packages ?? {},
    workspaceRoot
  );
  const policies = secondariesOf(configs);
  // A skipped package is neither listed nor checked: it may not be installed.
  const roots = Object.fromEntries(
    Object.entries(record).filter(([name]) => !isInSkipList(name, declared.skip))
  );
  const entries = withSecondaries(deps, roots, policies, packageJsonOf, declared.platform);
  const packages = entries.map(([key]) => key).filter(key => !isInSkipList(key, declared.skip));
  const custom = customEntries(shared.custom ?? {}, packages, workspaceRoot);
  const normalized = normalizeShared(
    [
      ...entries,
      ...Object.entries(custom).map(
        ([key, cfg]) => [key, inferPackageFromSecondary(toPosix(key)), cfg] as const
      ),
    ],
    declared,
    packageJsonOf,
    new Set(Object.keys(custom))
  );
  if (Object.keys(normalized).length === 0) {
    logger.warn(
      'shared selects no package, so nothing is shared. Check its .only() and .skip() calls, ' +
        'or leave shared out.'
    );
  }
  return {
    shared: normalized,
    secondaries: Object.fromEntries(
      Object.entries(policies)
        .filter(([name]) => name in normalized)
        .map(([name, { glob: _glob, ...policy }]) => [name, policy])
    ),
  };
}

type Policies = Record<string, ReturnType<typeof normalizeSecondaries>>;

const secondariesOf = (configs: Iterable<[string, DependencyConfig]>): Policies =>
  Object.fromEntries(
    [...configs].map(([key, cfg]) => [key, normalizeSecondaries(key, cfg.secondaries)])
  );

// key, package name, config.
type ListedEntry = readonly [string, string, SharedEntryConfig];

// Each package's main entry and the secondaries its policy lists, all with the package's config.
function withSecondaries(
  { io, repo }: ResolveSharedDeps,
  roots: Record<string, SharedEntryConfig>,
  policies: Policies,
  packageJsonOf: PackageJsonOf,
  platform: 'browser' | 'node' | undefined
): ListedEntry[] {
  return Object.entries(roots).flatMap(([name, cfg]) => {
    const packageJson = packageJsonOf(name);
    const policy = policies[name]!;
    if (!packageJson) assertNothingIncluded(name, policy.include);
    const listed = packageJson
      ? listSecondaries(name, packageJson, policy, {
          io,
          repo,
          platform: cfg.platform ?? platform ?? 'browser',
        })
      : ['.'];
    return listed.map((subpath): ListedEntry => [
      subpath === '.' ? name : `${name}/${subpath}`,
      name,
      cfg,
    ]);
  });
}

// An include is an explicit request, so it cannot wait for the walk to reach the package.
function assertNothingIncluded(name: string, include: readonly string[]): void {
  if (include.length === 0) return;
  throw new Error(
    `secondaries.include of '${name}' names ${listed(include)}, which does not resolve: the ` +
      `package is not installed. Install it, or remove the include.`
  );
}

const SHARED_KEYS = new Set(['packages', 'custom']);

function assertSharedShape(shared: SharedDependenciesConfig): void {
  const unknown = Object.keys(shared).filter(key => !SHARED_KEYS.has(key));
  if (unknown.length > 0) {
    const removed = removedInV5(
      "A package map directly in 'shared'",
      'shared: fromPackageJson(cfg), or move the map into shared.packages',
      'shared'
    );
    throw new Error(
      `'shared' takes only 'packages' and 'custom', and has ${listed(unknown)}. ${removed.message}`
    );
  }

  const packages = shared.packages as { get?: unknown; packages?: { ops?: unknown } } | undefined;
  if (typeof packages?.get === 'function' || Array.isArray(packages?.packages?.ops)) {
    throw new Error(
      `shared.packages holds a fromPackageJson() result, which already is { packages, custom }. ` +
        `Write shared: fromPackageJson(...).`
    );
  }
}

const isRecorded = (packages: PackagesConfig): packages is RecordedPackages =>
  Array.isArray(packages['ops']);

// A hand-written map declares its packages at the workspace root.
function readPackages(
  { io, repo }: ResolveSharedDeps,
  packages: PackagesConfig,
  workspaceRoot: string
): {
  record: Record<string, SharedEntryConfig>;
  packageJsonOf: PackageJsonOf;
  configs: Iterable<[string, DependencyConfig]>;
} {
  assertNoPackageInfo(configsOf(packages));
  assertNoIncludeSecondaries(configsOf(packages));
  if (!isRecorded(packages)) {
    assertWholePackages(Object.keys(packages), 'shared.packages');
    const sources = readDependencySources(repo, [{ folder: workspaceRoot }]);
    const declared = declaredBy(sources, [workspaceRoot]);
    const record = withDefaults(io, packages, declared);
    const placed = placedPackages(io, Object.entries(record), workspaceRoot);
    const lookup = { sources, fallback: workspaceRoot, placed };
    return {
      record,
      packageJsonOf: packageJsonResolver(lookup, repo),
      configs: Object.entries(record),
    };
  }

  assertNotPlacedMany(packages.base, 'The fromPackageJson() cfg');
  for (const op of packages.ops) {
    if (op.kind === 'patch') assertNotPlacedMany(op.cfg, '.patch()');
  }
  const folders = packages.projectPaths.map(projectPath => ({
    projectPath,
    folder: toDiskCaseCore(io, path.resolve(workspaceRoot, projectPath)),
  }));
  const sources = readDependencySources(repo, folders);
  const declared = declaredBy(
    sources,
    folders.map(({ folder }) => folder)
  );
  const selected = selectPackages(packages, declared);
  const lookup: DependencyLookup = {
    sources,
    fallback: path.dirname(findPackageJson(io, folders[0]?.folder ?? workspaceRoot)),
    placed: placedPackages(io, selected, workspaceRoot),
  };
  const packageJsonOf = packageJsonResolver(lookup, repo);
  return {
    record: sharePackages(selected, { ...lookup, packageJsonOf }, repo),
    packageJsonOf,
    configs: selected,
  };
}

function configsOf(packages: PackagesConfig): object[] {
  if (!isRecorded(packages)) return Object.values(packages);
  return [
    packages.base,
    ...packages.ops.flatMap(op =>
      op.kind === 'patch' ? [op.cfg] : op.kind === 'override' ? Object.values(op.packages) : []
    ),
  ];
}

function assertNoPackageInfo(configs: object[]): void {
  if (configs.some(cfg => Object.hasOwn(cfg, 'packageInfo'))) {
    throw removedInV5(
      'packageInfo',
      "a custom entry, fromPackageJson(cfg).custom({ 'name': { entryPoint, version } })",
      'package-info'
    );
  }
}

function assertNoIncludeSecondaries(configs: object[]): void {
  if (!configs.some(cfg => Object.hasOwn(cfg, 'includeSecondaries'))) return;
  throw removedInV5(
    'includeSecondaries',
    'secondaries: { prune, glob, include, exclude }',
    'secondaries'
  );
}

const declaredBy = (
  sources: ReadonlyMap<string, unknown>,
  folders: string[]
): DeclaredDependencies => ({
  names: new Set(sources.keys()),
  files: folders.map(folder => path.join(folder, 'package.json')),
});

function withDefaults(
  io: FileReaderPort,
  packages: Record<string, DependencyConfig>,
  declared: DeclaredDependencies
): Record<string, DependencyConfig> {
  const keys = Object.keys(packages);
  const unknown = keys.filter(
    key => !placesOrDeclares(key.replace(/\\/g, '/'), packages[key]!, declared.names)
  );
  const [rootPackageJson] = declared.files;
  if (unknown.length > 0 && rootPackageJson && !io.exists(rootPackageJson)) {
    throw new Error(
      `shared.packages names ${listed(unknown)}, and a hand-written map reads its dependencies ` +
        `from ${rootPackageJson}, which does not exist. Add it, or place each package with ` +
        `packageJson.`
    );
  }
  assertDeclared(unknown, 'shared.packages', declared);
  return Object.fromEntries(keys.map(key => [key, withPackageDefaults(packages[key]!)]));
}

function normalizeShared(
  listed: readonly ListedEntry[],
  { skip, chunks, platform }: Pick<SharedFields, 'skip' | 'chunks' | 'platform'>,
  packageJsonOf: PackageJsonOf,
  custom: ReadonlySet<string>
): NormalizedSharedDependenciesConfig {
  const kept = listed
    .map(([key, packageName, cfg]) => [key.replace(/\\/g, '/'), packageName, cfg] as const)
    .filter(([key]) => !isInSkipList(key, skip));
  // Only custom keys can share a package with another entry and differ: the main entry, else the
  // first, gives the package its config.
  const packageOf = new Map(kept.map(([key, packageName]) => [key, packageName]));
  const sources = packageSources(packageOf.keys(), key => packageOf.get(key)!);
  const configOf = new Map(kept.map(([key, , cfg]) => [key, cfg]));

  const ignoredChunks: string[] = [];
  const packageJsons = new Map<string, string | null>();
  const entries = kept.map(([key, packageName, own]): [string, SharedEntry] => {
    const sharedConfig = configOf.get(sources.get(packageName)!)!;
    const build = sharedConfig.build ?? 'default';
    if (build === 'pool' && !normalizePackageName(sharedConfig.pool ?? '')) {
      throw new Error(
        `Shared package '${key}' sets build: 'pool' without a pool. Add pool: '<name>' to build ` +
          `it with the other packages of that pool, or use build: 'package'.`
      );
    }

    // Without a bundle of its own, a package is built with the global `chunks`.
    const ownChunks = build === 'default' ? undefined : sharedConfig.chunks;
    if (
      build === 'default' &&
      sharedConfig.chunks !== undefined &&
      sharedConfig.chunks !== chunks
    ) {
      ignoredChunks.push(packageName);
    }

    // A custom entry has no package around it.
    if (!custom.has(key) && !packageJsons.has(packageName)) {
      packageJsons.set(packageName, packageJsonOf(packageName));
    }
    const packageJson = packageJsons.get(packageName);
    return [
      key,
      {
        packageName,
        // Only a hand-written key arrives unresolved; it is shared as written until sharing/05 (D26).
        requiredVersion:
          typeof sharedConfig.requiredVersion === 'string' ? sharedConfig.requiredVersion : 'auto',
        singleton: sharedConfig.singleton ?? PACKAGE_DEFAULTS.singleton,
        strictVersion: sharedConfig.strictVersion ?? PACKAGE_DEFAULTS.strictVersion,
        version: sharedConfig.version,
        ...(ownChunks !== undefined && { chunks: ownChunks }),
        packageInfo: own.packageInfo as SharedEntry['packageInfo'],
        ...(own.prune === false && { prune: false as const }),
        platform: own.platform ?? platform ?? 'browser',
        build,
        ...(sharedConfig.shareScope && { shareScope: sharedConfig.shareScope }),
        ...(sharedConfig.pool && { pool: sharedConfig.pool }),
        ...(sharedConfig.preload && { preload: true as const }),
        ...(packageJson && { packageJson }),
      },
    ];
  });

  warnIgnoredChunks(ignoredChunks, chunks);
  warnChunksConflicts(entries);

  return byPackage(entries);
}

// Secondaries inherit their package's config, so one setting is reported once per package.
function warnIgnoredChunks(packageNames: string[], chunks: boolean): void {
  if (packageNames.length === 0) return;
  const packages = [...new Set(packageNames)];
  logger.warn(
    `Shared packages ${listed(packages)} set chunks: ${!chunks}, but ` +
      `in the shared bundle they are built with the global chunks: ` +
      `${chunks}. Remove chunks, or give the package a bundle of its own with build: ` +
      `'separate', 'package' or 'pool'.`
  );
}

// Checked here rather than in the planner, which runs again on every watch rebuild. A package's
// entry points share one chunks setting, so only packages of one pool can disagree.
function warnChunksConflicts(entries: ReadonlyArray<[string, SharedEntry]>): void {
  const bundles = new Map<string, Record<string, Set<string>>>();
  for (const [key, cfg] of entries) {
    if (cfg.chunks === undefined) continue;
    const { bundleName } = sharedBundleOf(key, cfg);
    const votes = bundles.get(bundleName) ?? {};
    (votes[String(cfg.chunks)] ??= new Set()).add(cfg.packageName);
    bundles.set(bundleName, votes);
  }

  for (const [bundleName, votes] of bundles) {
    if (Object.keys(votes).length < 2) continue;
    logger.warn(
      `Shared packages ${listed([...votes['true']!])} (chunks: true) and ` +
        `${listed([...votes['false']!])} (chunks: false) are built in one bundle, ` +
        `'${bundleName}', which can only take one chunks setting, so the first one listed in ` +
        `shared wins. Set the same value on all of them.`
    );
  }
}
