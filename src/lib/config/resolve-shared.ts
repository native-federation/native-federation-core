import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  NormalizedSecondaries,
  SharedEntry,
  SharedEntryConfig,
  NormalizedSharedDependenciesConfig,
  PackagesConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type { DeclaredFederationConfig } from '../domain/config/federation-config.contract.js';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import { quotedList as listed } from '../utils/format-list.js';
import { packageJsonResolver, sharePackages } from './share-utils.js';
import { assertWholePackages, PACKAGE_DEFAULTS, withPackageDefaults } from './select-packages.js';
import { removedInV5 } from './migration-guide.js';
import { customEntries } from './custom-dependencies.js';
import { dropExternalPackages } from './drop-external-declarations.js';
import { placedPackages } from './placed-packages.js';
import { sharedEntries } from './shared-entries.js';
import { toPosix } from '../utils/path-patterns.js';
import { isPlainObject, listSecondaries, normalizeSecondaries } from './package-secondaries.js';
import { logger } from '../utils/logger.js';
import { normalizePackageName, sharedBundleOf } from '../utils/normalize.js';

interface ResolveSharedDeps {
  io: FileReaderPort & GlobPort;
  repo: PackageJsonRepository;
}

// What normalize reads: a builder's get() result, else `shared` as written. Anything with a `get`
// function is taken for a builder, a Map too; the shape check sees the rest.
export async function readShared(
  shared: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig> | undefined,
  context: { workspaceRoot: string }
): Promise<SharedDependenciesConfig | undefined> {
  const builder = shared as Partial<ConfigBuilder<SharedDependenciesConfig>> | undefined;
  if (typeof builder?.get !== 'function') return shared as SharedDependenciesConfig | undefined;
  const value = await builder.get(context);
  if (value === undefined || value === null) {
    throw new Error(
      `'shared' has a get() that resolved to ${value}; 'shared' takes { packages, custom } or a ` +
        "builder such as fromPackageJson('package.json')."
    );
  }
  return value;
}

// `shared` as the builder's get() resolved it.
type SharedFields = Pick<DeclaredFederationConfig, 'chunks' | 'platform'> & {
  shared?: SharedDependenciesConfig;
};

export function resolveSharedConfig(
  deps: ResolveSharedDeps,
  declared: SharedFields,
  workspaceRoot: string,
  externals: readonly string[]
): NormalizedSharedDependenciesConfig {
  const shared = declared.shared;
  if (shared === undefined || shared === null) {
    logger.info('Nothing is shared: the config has no shared.');
    return {};
  }
  assertSharedShape(shared);

  // Before the lookup, so a declared package the host provides need not be installed.
  const { record, packageJsonOf } = readPackages(
    deps,
    dropExternalPackages(externals, shared.packages ?? {}),
    workspaceRoot
  );
  const listed = listEntryPoints(
    deps,
    { roots: record, packageJsonOf },
    secondariesOf(Object.entries(record)),
    declared.platform
  );
  const packages = listed.map(({ name }) => name);
  const custom = Object.entries(customEntries(shared.custom ?? {}, packages, workspaceRoot)).map(
    ([key, cfg]): ListedPackage => ({
      name: toPosix(key),
      cfg,
      entryPoints: [key],
      secondaries: DEFAULT_SECONDARIES,
    })
  );
  const normalized = normalizeShared([...listed, ...custom], declared);
  // From what was declared: keys the externals dropped already warned, naming the external.
  if (Object.keys(shared.packages ?? {}).length + Object.keys(shared.custom ?? {}).length === 0) {
    logger.warn(
      'shared selects no package, so nothing is shared. Check its .only() and .skip() calls, ' +
        'or leave shared out.'
    );
  }
  return normalized;
}

type Policies = Record<string, ReturnType<typeof normalizeSecondaries>>;

const secondariesOf = (configs: Iterable<[string, DependencyConfig]>): Policies =>
  Object.fromEntries(
    [...configs].map(([key, cfg]) => [key, normalizeSecondaries(key, cfg.secondaries)])
  );

const DEFAULT_SECONDARIES: NormalizedSecondaries = { prune: true, include: [], exclude: [] };

// A selected package with the entry points its policy lists, possibly none.
interface ListedPackage {
  name: string;
  cfg: SharedEntryConfig;
  packageJson?: string;
  entryPoints: string[];
  secondaries: NormalizedSecondaries;
}

function listEntryPoints(
  { io, repo }: ResolveSharedDeps,
  {
    roots,
    packageJsonOf,
  }: { roots: Record<string, SharedEntryConfig>; packageJsonOf: (name: string) => string },
  policies: Policies,
  platform: 'browser' | 'node' | undefined
): ListedPackage[] {
  return Object.entries(roots).map(([name, cfg]) => {
    const packageJson = packageJsonOf(name);
    const { glob: _glob, ...secondaries } = policies[name]!;
    const subpaths = listSecondaries(name, packageJson, policies[name]!, {
      io,
      repo,
      platform: cfg.platform ?? platform ?? 'browser',
    });
    return {
      name,
      cfg,
      packageJson,
      entryPoints: subpaths.map(subpath => (subpath === '.' ? name : `${name}/${subpath}`)),
      secondaries,
    };
  });
}

const SHARED_KEYS = new Set(['packages', 'custom']);

export const kindOf = (value: unknown): string =>
  Array.isArray(value)
    ? 'an array'
    : value === null || value === undefined
      ? String(value)
      : typeof value === 'object'
        ? `an instance of ${(value as object).constructor?.name ?? 'a class'}`
        : `a ${typeof value}`;

// A builder is a plain object with a `get` function; anything else not plain is named for its kind.
function assertMap(value: unknown, field: string, maps: string): void {
  if (value === undefined) return;
  if (isPlainObject(value) && typeof value['get'] === 'function') {
    throw new Error(
      `${field} holds a fromPackageJson() result, which already is { packages, custom }. ` +
        `Write shared: fromPackageJson(...).`
    );
  }
  if (!isPlainObject(value)) throw new Error(`${field} maps ${maps}, and is ${kindOf(value)}.`);
}

function assertSharedShape(shared: SharedDependenciesConfig): void {
  if (!isPlainObject(shared)) {
    throw new Error(
      `'shared' takes { packages, custom } or a builder such as fromPackageJson('package.json'), ` +
        `and is ${kindOf(shared)}.`
    );
  }
  const unknown = Object.keys(shared).filter(key => !SHARED_KEYS.has(key));
  if (unknown.length > 0) {
    const removed = removedInV5(
      "A package map directly in 'shared'",
      "shared: fromPackageJson('package.json', cfg), or move the map into shared.packages",
      'shared'
    );
    throw new Error(
      `'shared' takes only 'packages' and 'custom', and has ${listed(unknown)}. ${removed.message}`
    );
  }

  assertMap(shared.packages, 'shared.packages', 'a package name to its config');
  assertMap(shared.custom, 'shared.custom', 'a name to { entryPoint, version }');
  // Over every key, before externals drop any and before any lookup.
  const packages = shared.packages ?? {};
  for (const [key, cfg] of Object.entries(packages)) {
    if (!isPlainObject(cfg)) throw new Error(`shared.packages '${key}' must be a plain object.`);
  }
  assertNoPackageInfo(Object.values(packages));
  assertNoIncludeSecondaries(Object.values(packages));
  assertWholePackages(Object.keys(packages), 'shared.packages');
}

// Every key is looked up from the workspace root, or at its own package.json when placed.
function readPackages(
  { io, repo }: ResolveSharedDeps,
  packages: PackagesConfig,
  workspaceRoot: string
): { record: Record<string, SharedEntryConfig>; packageJsonOf: (name: string) => string } {
  const selected = Object.entries(packages).map(([key, cfg]): [string, DependencyConfig] => [
    toPosix(key),
    withPackageDefaults(cfg),
  ]);
  const placed = placedPackages(io, selected, workspaceRoot);
  const packageJsonOf = packageJsonResolver(workspaceRoot, placed, repo);
  const installed = (key: string) => {
    const packageJson = packageJsonOf(key);
    if (packageJson) return packageJson;
    throw new Error(`Could not resolve '${key}' from ${workspaceRoot}.`);
  };
  return { record: sharePackages(selected, installed, repo), packageJsonOf: installed };
}

function assertNoPackageInfo(configs: object[]): void {
  if (configs.some(cfg => Object.hasOwn(cfg, 'packageInfo'))) {
    throw removedInV5(
      'packageInfo',
      "a custom entry, fromPackageJson('package.json', cfg).custom({ 'name': { entryPoint, version } })",
      'package-info'
    );
  }
}

export function assertNoIncludeSecondaries(configs: object[]): void {
  if (!configs.some(cfg => Object.hasOwn(cfg, 'includeSecondaries'))) return;
  throw removedInV5(
    'includeSecondaries',
    'secondaries: { prune, glob, include, exclude }',
    'secondaries'
  );
}

// A package that `exclude` emptied stays, so the prune can record what reaches it.
function normalizeShared(
  packages: readonly ListedPackage[],
  { chunks, platform }: Pick<SharedFields, 'chunks' | 'platform'>
): NormalizedSharedDependenciesConfig {
  const ignoredChunks: string[] = [];
  const shared: NormalizedSharedDependenciesConfig = {};
  for (const { name, cfg, packageJson, entryPoints, secondaries } of packages) {
    const build = cfg.build ?? 'default';
    if (build === 'pool' && !normalizePackageName(cfg.pool ?? '')) {
      throw new Error(
        `Shared package '${name}' sets build: 'pool' without a pool. Add pool: '<name>' to build ` +
          `it with the other packages of that pool, or use build: 'package'.`
      );
    }

    // Without a bundle of its own, a package is built with the global `chunks`.
    const ownChunks = build === 'default' ? undefined : cfg.chunks;
    if (build === 'default' && cfg.chunks !== undefined && cfg.chunks !== chunks) {
      ignoredChunks.push(name);
    }

    const entry = cfg.prune === false ? { prune: false as const } : {};
    shared[toPosix(name)] = {
      requiredVersion: typeof cfg.requiredVersion === 'string' ? cfg.requiredVersion : 'auto',
      singleton: cfg.singleton ?? PACKAGE_DEFAULTS.singleton,
      strictVersion: cfg.strictVersion ?? PACKAGE_DEFAULTS.strictVersion,
      version: cfg.version,
      ...(ownChunks !== undefined && { chunks: ownChunks }),
      ...(cfg.packageInfo && { packageInfo: { ...cfg.packageInfo, esm: !!cfg.packageInfo.esm } }),
      platform: cfg.platform ?? platform ?? 'browser',
      build,
      ...(cfg.shareScope && { shareScope: cfg.shareScope }),
      ...(cfg.pool && { pool: cfg.pool }),
      ...(cfg.preload && { preload: true as const }),
      ...(packageJson && { packageJson }),
      secondaries,
      entryPoints: Object.fromEntries(entryPoints.map(key => [toPosix(key), entry])),
    };
  }

  warnIgnoredChunks(ignoredChunks, chunks);
  warnChunksConflicts(Object.entries(sharedEntries(shared)));

  return shared;
}

function warnIgnoredChunks(packages: string[], chunks: boolean): void {
  if (packages.length === 0) return;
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
