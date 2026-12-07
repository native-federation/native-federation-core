import * as path from 'path';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  NormalizedDependencyConfig,
  SharedEntryConfig,
  NormalizedSharedDependenciesConfig,
  PackagesConfig,
  RecordedPackages,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type { DeclaredFederationConfig } from '../domain/config/federation-config.contract.js';
import type { PreparedSkipList } from '../domain/config/skip-list.contract.js';
import { isInSkipList, prepareSkipList } from './default-skip-list.js';
import { readDependencySources } from './dependency-sources.js';
import { folderOf, sharePackages, type DependencyLookup } from './share-utils.js';
import {
  assertDeclared,
  declaresPackage,
  PACKAGE_DEFAULTS,
  selectPackages,
  type DeclaredDependencies,
} from './select-packages.js';
import { findPackageJson } from './project-paths.js';
import { removedInV5 } from './migration-guide.js';
import { customEntries } from './custom-dependencies.js';
import { alignToPackages, warnIgnoredPackageConfig } from './package-config.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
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

// Read when the build starts: the config only recorded what to read.
export function resolveSharedConfig(
  deps: ResolveSharedDeps,
  declared: SharedFields,
  workspaceRoot: string
): NormalizedSharedDependenciesConfig {
  const shared = declared.shared;
  if (!shared) {
    logger.info('Nothing is shared: the config has no shared.');
    return {};
  }
  assertSharedShape(shared);

  const { record, lookup } = readPackages(deps, shared.packages ?? {}, workspaceRoot);
  const custom = customEntries(shared.custom ?? {}, Object.keys(record), workspaceRoot);
  const normalized = normalizeShared(
    { ...record, ...custom },
    declared.skip,
    declared.chunks,
    declared.platform
  );
  if (Object.keys(normalized).length === 0) {
    logger.warn(
      'shared selects no package, so nothing is shared. Check its .only() and .skip() calls, ' +
        'or leave shared out.'
    );
  }
  return withPackageJsons(normalized, lookup, deps.repo, new Set(Object.keys(custom)));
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
): { record: Record<string, SharedEntryConfig>; lookup: DependencyLookup } {
  assertNoPackageInfo(configsOf(packages));
  if (!isRecorded(packages)) {
    const lookup = {
      sources: readDependencySources(repo, [{ folder: workspaceRoot }]),
      fallback: workspaceRoot,
    };
    return { record: withDefaults(packages, declaredBy(lookup, [workspaceRoot])), lookup };
  }

  const folders = packages.projectPaths.map(projectPath => ({
    projectPath,
    folder: toDiskCaseCore(io, path.resolve(workspaceRoot, projectPath)),
  }));
  const lookup: DependencyLookup = {
    sources: readDependencySources(repo, folders),
    fallback: path.dirname(findPackageJson(io, folders[0]?.folder ?? workspaceRoot)),
  };
  const selected = selectPackages(
    packages,
    declaredBy(
      lookup,
      folders.map(({ folder }) => folder)
    )
  );
  const skipped = packages.ops.flatMap(op => (op.kind === 'skip' ? op.names : []));
  return {
    record: sharePackages(io, selected, lookup, prepareSkipList(skipped), repo),
    lookup,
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

const declaredBy = ({ sources }: DependencyLookup, folders: string[]): DeclaredDependencies => ({
  names: new Set(sources.keys()),
  files: folders.map(folder => path.join(folder, 'package.json')),
});

function withDefaults(
  packages: Record<string, DependencyConfig>,
  declared: DeclaredDependencies
): Record<string, DependencyConfig> {
  const keys = Object.keys(packages);
  assertDeclared(
    keys.filter(key => !declaresPackage(key.replace(/\\/g, '/'), declared.names)),
    'shared.packages',
    declared
  );
  return Object.fromEntries(
    keys.map(key => [key, { ...PACKAGE_DEFAULTS, ...packages[key] } as DependencyConfig])
  );
}

// Each package's own package.json, looked up once from the folder that declares it; a custom entry
// has no package around it.
function withPackageJsons(
  shared: NormalizedSharedDependenciesConfig,
  lookup: DependencyLookup,
  repo: PackageJsonRepository,
  custom: ReadonlySet<string>
): NormalizedSharedDependenciesConfig {
  const byPackage = new Map<string, string | null>();
  const packageJsonOf = (name: string) => {
    if (!byPackage.has(name)) {
      byPackage.set(name, repo.findDepPackageJson(name, folderOf(lookup, name)));
    }
    return byPackage.get(name);
  };

  return Object.fromEntries(
    Object.entries(shared).map(([key, cfg]) => {
      if (custom.has(key)) return [key, cfg];
      const packageJson = packageJsonOf(inferPackageFromSecondary(key));
      return [key, packageJson ? { ...cfg, packageJson } : cfg];
    })
  );
}

function normalizeShared(
  shared: Record<string, SharedEntryConfig>,
  skip: PreparedSkipList,
  chunks: boolean,
  platform: 'browser' | 'node' | undefined
): NormalizedSharedDependenciesConfig {
  const kept = Object.fromEntries(
    Object.entries(shared)
      .map(([key, cfg]) => [key.replace(/\\/g, '/'), cfg] as const)
      .filter(([key]) => !isInSkipList(key, skip))
  );
  const { configs, ignored } = alignToPackages(kept, inferPackageFromSecondary);
  warnIgnoredPackageConfig(ignored);

  const ignoredChunks: string[] = [];

  const result = Object.keys(configs).reduce<NormalizedSharedDependenciesConfig>((acc, key) => {
    const sharedConfig = configs[key]!;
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
      ignoredChunks.push(key);
    }

    const normalizedConfig: NormalizedDependencyConfig = {
      requiredVersion: sharedConfig.requiredVersion ?? 'auto',
      singleton: sharedConfig.singleton ?? false,
      strictVersion: sharedConfig.strictVersion ?? false,
      version: sharedConfig.version,
      ...(ownChunks !== undefined && { chunks: ownChunks }),
      includeSecondaries:
        typeof sharedConfig.includeSecondaries === 'object'
          ? !!sharedConfig.includeSecondaries.keepAll
          : sharedConfig.includeSecondaries,
      packageInfo: sharedConfig.packageInfo as NormalizedDependencyConfig['packageInfo'],
      ...(sharedConfig.prune === false && { prune: false as const }),
      platform: sharedConfig.platform ?? platform ?? 'browser',
      build,
      ...(sharedConfig.shareScope && { shareScope: sharedConfig.shareScope }),
      ...(sharedConfig.pool && { pool: sharedConfig.pool }),
      ...(sharedConfig.preload && { preload: true as const }),
    };
    return {
      ...acc,
      [key]: normalizedConfig,
    };
  }, {});

  warnIgnoredChunks(ignoredChunks, chunks);
  warnChunksConflicts(result);

  return result;
}

// Secondaries inherit their package's config, so one setting is reported once per package.
function warnIgnoredChunks(keys: string[], chunks: boolean): void {
  if (keys.length === 0) return;
  const packages = [...new Set(keys.map(inferPackageFromSecondary))];
  logger.warn(
    `Shared packages ${listed(packages)} set chunks: ${!chunks}, but ` +
      `in the shared bundle they are built with the global chunks: ` +
      `${chunks}. Remove chunks, or give the package a bundle of its own with build: ` +
      `'separate', 'package' or 'pool'.`
  );
}

const listed = (names: string[]) => names.map(name => `'${name}'`).join(', ');

// Checked here rather than in the planner, which runs again on every watch rebuild. A package's
// entry points share one chunks setting, so only packages of one pool can disagree.
function warnChunksConflicts(shared: NormalizedSharedDependenciesConfig): void {
  const bundles = new Map<string, Record<string, Set<string>>>();
  for (const [key, cfg] of Object.entries(shared)) {
    if (cfg.chunks === undefined) continue;
    const { bundleName } = sharedBundleOf(key, cfg);
    const votes = bundles.get(bundleName) ?? {};
    (votes[String(cfg.chunks)] ??= new Set()).add(inferPackageFromSecondary(key));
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
