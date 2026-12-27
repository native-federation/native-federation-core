import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  SharedEntryConfig,
  NormalizedSharedDependenciesConfig,
  PackagesConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type {
  DeclaredFederationConfig,
  NormalizedSharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import { quotedList as listed } from '../utils/format-list.js';
import { packageJsonResolver, sharedVersions } from './share-utils.js';
import {
  assertWholePackages,
  PACKAGE_DEFAULTS,
  readBuilder,
  withPackageDefaults,
} from './select-packages.js';
import { MIGRATION_GUIDE, removedInV5 } from './migration-guide.js';
import { checkSharedPackages } from './check-config.js';
import { customEntries } from './custom-dependencies.js';
import { dropExternalPackages } from './drop-external-declarations.js';
import { placedPackages } from './placed-packages.js';
import { toPosix } from '../utils/path-patterns.js';
import {
  isPlainObject,
  listSecondaries,
  normalizeSecondaries,
  type ListedPackage,
} from './package-secondaries.js';
import { logger } from '../utils/logger.js';

interface ResolveSharedDeps {
  io: FileReaderPort & GlobPort;
  repo: PackageJsonRepository;
}

export const readShared = (
  shared: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig> | undefined,
  context: { workspaceRoot: string }
): Promise<SharedDependenciesConfig | undefined> =>
  readBuilder(
    shared,
    context,
    'shared',
    "{ packages, custom } or a builder such as fromPackageJson('package.json')"
  );

// `shared` as the builder's get() resolved it.
type SharedFields = Pick<DeclaredFederationConfig, 'platform' | 'shareScope'> & {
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
  const custom = customEntries(shared.custom ?? {}, packages, workspaceRoot);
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

function listEntryPoints(
  { io, repo }: ResolveSharedDeps,
  {
    roots,
    packageJsonOf,
  }: { roots: Record<string, SharedEntryConfig>; packageJsonOf: (name: string) => string },
  policies: Policies,
  platform: 'browser' | 'node'
): ListedPackage[] {
  return Object.entries(roots).map(([name, cfg]) => {
    const packageJson = packageJsonOf(name);
    const { glob: _glob, ...secondaries } = policies[name]!;
    const subpaths = listSecondaries(name, packageJson, policies[name]!, {
      io,
      repo,
      platform,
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
  assertNoRemovedFields(Object.values(packages));
  assertNoRemovedFields(Object.values(shared.custom ?? {}), ['platform']);
  assertWholePackages(Object.keys(packages), 'shared.packages');
  checkSharedPackages(packages);
}

// A key no `packageJson` places is looked up from the workspace root.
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
    throw new Error(
      `Could not resolve '${key}' from ${workspaceRoot}, or from the folder of the package.json ` +
        `that declares it. Install it, or set packageJson on it to say where it is.`
    );
  };
  // To refuse a config early; a record takes them from the run that bundled it.
  for (const [key, cfg] of selected)
    sharedVersions(key, { ...cfg, packageJson: installed(key) }, repo);
  return { record: Object.fromEntries(selected), packageJsonOf: installed };
}

const REMOVED_FIELDS: Record<string, Parameters<typeof removedInV5>> = {
  packageInfo: [
    'packageInfo',
    "a custom entry, fromPackageJson('package.json', cfg).custom({ 'name': { entryPoint, version } })",
    'package-info',
  ],
  version: [
    'version on a shared package',
    'requiredVersion for the range, or requiredVersion: { version } to override the installed ' +
      'version',
    'version',
  ],
  includeSecondaries: [
    'includeSecondaries',
    'secondaries: { prune, glob, include, exclude }',
    'secondaries',
  ],
  platform: [
    'platform on a shared package',
    'the top-level platform, withNativeFederation({ platform })',
    'platform',
  ],
};

export function assertNoRemovedFields(
  configs: object[],
  fields: readonly string[] = Object.keys(REMOVED_FIELDS)
): void {
  for (const field of fields) {
    if (configs.some(cfg => (cfg as Record<string, unknown>)[field] !== undefined)) {
      throw removedInV5(...REMOVED_FIELDS[field]!);
    }
  }
}

// A package that `exclude` emptied stays, so the prune can record what reaches it.
function normalizeShared(
  packages: readonly ListedPackage[],
  { shareScope }: Pick<SharedFields, 'shareScope'>
): NormalizedSharedDependenciesConfig {
  const shared: NormalizedSharedDependenciesConfig = {};
  for (const { name, cfg, packageJson, custom, entryPoints, secondaries } of packages) {
    const build = cfg.build ?? PACKAGE_DEFAULTS.build;
    if (build !== 'package' && build !== 'pool') {
      throw new Error(
        `Shared package '${name}' sets build: '${build as string}'; a shared package takes ` +
          `'package' (the default) or 'pool'. See ${MIGRATION_GUIDE}#build.`
      );
    }
    if (build === 'pool' && !cfg.pool) {
      throw new Error(
        `Shared package '${name}' sets build: 'pool' without a pool. Add pool: '<name>' to build ` +
          `it with the other packages of that pool, or leave build out.`
      );
    }

    const entry = cfg.prune === false ? { prune: false as const } : {};
    const scope = cfg.shareScope || shareScope;
    shared[toPosix(name)] = {
      requiredVersion: cfg.requiredVersion ?? PACKAGE_DEFAULTS.requiredVersion,
      singleton: cfg.singleton ?? PACKAGE_DEFAULTS.singleton,
      strictVersion: cfg.strictVersion ?? PACKAGE_DEFAULTS.strictVersion,
      ...(cfg.chunks !== undefined && { chunks: cfg.chunks }),
      ...(custom && { custom }),
      build,
      ...(scope && { shareScope: scope }),
      ...(cfg.pool && { pool: cfg.pool }),
      ...(cfg.preload && { preload: true as const }),
      ...(packageJson && { packageJson }),
      secondaries,
      entryPoints: Object.fromEntries(entryPoints.map(key => [toPosix(key), entry])),
    };
  }
  return shared;
}

// The runtime forms one pool per share scope. Normalize writes no empty scope.
export function warnSplitPools(
  shared: NormalizedSharedDependenciesConfig,
  mappings: NormalizedSharedMappingsConfig
): void {
  const pooledIn = (packages: Record<string, { build?: string; pool?: string }>, label: string) =>
    Object.keys(packages).filter(
      name => packages[name]!.build === 'pool' && packages[name]!.pool === label
    );
  const byLabel = new Map<string, [name: string, scope: string | undefined][]>();
  for (const [name, pkg] of Object.entries({ ...shared, ...mappings })) {
    if (pkg.pool) byLabel.set(pkg.pool, [...(byLabel.get(pkg.pool) ?? []), [name, pkg.shareScope]]);
  }
  for (const [label, members] of byLabel) {
    if (new Set(members.map(([, scope]) => scope)).size > 1) {
      logger.warn(
        `Packages ${listed(members.map(([name]) => name))} share pool '${label}' but not ` +
          `a shareScope, so the runtime makes one pool per scope. Give them one shareScope.`
      );
    }
    const packages = pooledIn(shared, label);
    const libraries = pooledIn(mappings, label);
    if (packages.length > 0 && libraries.length > 0) {
      logger.warn(
        `Shared packages ${listed(packages)} and mappings ${listed(libraries)} set build: 'pool' ` +
          `with pool '${label}', but shared packages and mappings are never built in one bundle; ` +
          'the label only groups them at runtime.'
      );
    }
  }
}
