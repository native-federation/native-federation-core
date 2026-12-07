import * as path from 'path';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  NormalizedDependencyConfig,
  NormalizedSharedDependenciesConfig,
  PackagesConfig,
  PackagesOp,
  RecordedPackages,
  SharedDependenciesConfig,
  ShareExternalsOptions,
} from '../domain/config/dependency-config.contract.js';
import type { DeclaredFederationConfig } from '../domain/config/federation-config.contract.js';
import type { PreparedSkipList, SkipList } from '../domain/config/skip-list.contract.js';
import { DEFAULT_SKIP_LIST, isInSkipList } from './default-skip-list.js';
import { fromPackageJson } from './from-package-json.js';
import { readDependencySources } from './dependency-sources.js';
import { folderOf, shareAllCore, type DependencyLookup, type SharedPatch } from './share-utils.js';
import { findPackageJson } from './project-paths.js';
import { removedInV5 } from './migration-guide.js';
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
  if (!declared.shared) assertRootPackageJson(deps.io, workspaceRoot);
  const shared = declared.shared ?? defaultShared();
  assertSharedShape(shared);

  const { record, lookup } = readPackages(deps, shared.packages ?? {}, workspaceRoot);
  const normalized = normalizeShared(record, declared.skip, declared.chunks, declared.platform);
  return withPackageJsons(normalized, lookup, deps.repo);
}

const defaultShared = (): SharedDependenciesConfig =>
  fromPackageJson({
    singleton: true,
    strictVersion: true,
    requiredVersion: 'auto',
    platform: 'browser',
  }).get();

function assertRootPackageJson(io: FileReaderPort, workspaceRoot: string): void {
  const packageJson = path.join(workspaceRoot, 'package.json');
  if (io.exists(packageJson)) return;
  throw new Error(
    `shared is not set, so core reads ${packageJson}, which does not exist. ` +
      `Set shared: fromPackageJson(cfg, projectPath).`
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

  const custom = Object.keys(shared.custom ?? {});
  if (custom.length > 0) {
    throw new Error(
      `shared.custom has ${listed(custom)}, and this core does not read custom entries yet. ` +
        `Declare them in shared.packages.`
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
): { record: Record<string, DependencyConfig>; lookup: DependencyLookup } {
  if (!isRecorded(packages)) {
    return { record: packages, lookup: { sources: new Map(), fallback: workspaceRoot } };
  }

  const calls = replay(packages.ops);
  const folders = packages.projectPaths.map(projectPath => ({
    projectPath,
    folder: toDiskCaseCore(io, path.resolve(workspaceRoot, projectPath)),
  }));
  const lookup: DependencyLookup = {
    sources: readDependencySources(repo, folders),
    fallback: path.dirname(findPackageJson(io, folders[0]?.folder ?? workspaceRoot)),
  };
  return { record: shareAllCore(io, packages.base, calls, lookup, repo), lookup };
}

// The calls as 4.x applied them: `.only` calls union, and an override replaces a package outright.
function replay(ops: readonly PackagesOp[]) {
  const skipList: SkipList = [...DEFAULT_SKIP_LIST];
  const only: string[] = [];
  const patches: SharedPatch[] = [];
  let overrides: ShareExternalsOptions = {};

  for (const op of ops) {
    switch (op.kind) {
      case 'only':
        only.push(...op.names);
        break;
      case 'skip':
        skipList.push(...op.names);
        break;
      case 'patch':
        patches.push({ patterns: op.names, cfg: op.cfg });
        break;
      case 'override':
        overrides = { ...overrides, ...op.packages };
        break;
      default:
        throw new Error(
          `shared.packages records a call this core does not know, ` +
            `'${String((op as { kind?: unknown }).kind)}'. Another core copy behind ` +
            `@softarc/native-federation/config is the likely cause.`
        );
    }
  }
  return { skipList, overrides, patches, ...(only.length > 0 && { filter: only }) };
}

// Each package's own package.json, looked up once from the folder that declares it.
function withPackageJsons(
  shared: NormalizedSharedDependenciesConfig,
  lookup: DependencyLookup,
  repo: PackageJsonRepository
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
      const packageJson = packageJsonOf(inferPackageFromSecondary(key));
      return [key, packageJson ? { ...cfg, packageJson } : cfg];
    })
  );
}

function normalizeShared(
  shared: Record<string, DependencyConfig>,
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
