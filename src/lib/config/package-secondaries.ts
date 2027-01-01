import * as path from 'path';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { ExportEntry, PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  NormalizedSecondaries,
  NormalizedSharedPackage,
  SecondariesConfig,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import type { Unpublished } from '../domain/core/federation-cache.contract.js';
import { findOptimalExport, leavesOut, NOT_EXPORTED } from '../utils/package/exports-resolver.js';
import { resolveInstalledPackageInfo } from '../utils/package/entry-point-resolver.js';
import { resolvePackageJsonExportsWildcardCore } from '../utils/package/resolve-wildcard-keys.js';
import { matchesWildcard, toPosix } from '../utils/path-patterns.js';
import { resolveModuleFile } from '../utils/module-file.js';
import { subpathOf } from '../utils/normalize.js';
import { logger } from '../utils/logger.js';

const toSubpath = (entry: string): string => entry.replace(/^\.\//, '') || '.';

const SECONDARIES_FIELDS = new Set(['prune', 'glob', 'include', 'exclude']);

export const DEFAULT_SECONDARIES: NormalizedSecondaries = { prune: true, include: [], exclude: [] };

// Here, not in resolve-shared.ts, so custom-dependencies.ts can build one without an import cycle.
export interface ListedPackage {
  name: string;
  cfg: SharedEntryConfig;
  packageJson?: string;
  custom?: NormalizedSharedPackage['custom'];
  entryPoints: string[];
  secondaries: NormalizedSecondaries;
}

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

export const kindOf = (value: unknown): string =>
  Array.isArray(value)
    ? 'an array'
    : value === null || value === undefined
      ? String(value)
      : typeof value === 'object'
        ? `an instance of ${(value as object).constructor?.name ?? 'a class'}`
        : `a ${typeof value}`;

const isPathList = (value: unknown): boolean =>
  value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));

const isFlag = (value: unknown): boolean => value === undefined || typeof value === 'boolean';

const isSecondariesConfig = (value: unknown): value is SecondariesConfig =>
  isPlainObject(value) &&
  Object.keys(value).every(key => SECONDARIES_FIELDS.has(key)) &&
  isFlag(value['prune']) &&
  isFlag(value['glob']) &&
  isPathList(value['include']) &&
  isPathList(value['exclude']);

export function normalizeSecondaries(
  name: string,
  secondaries: SecondariesConfig | undefined
): NormalizedSecondaries & { glob: boolean } {
  if (secondaries !== undefined && !isSecondariesConfig(secondaries)) {
    throw new Error(
      `Shared package '${name}' sets secondaries: ${JSON.stringify(secondaries)}; it takes ` +
        `{ prune, glob, include, exclude }, with prune and glob as booleans and include and ` +
        `exclude as arrays of paths.`
    );
  }
  return {
    prune: secondaries?.prune ?? true,
    glob: secondaries?.glob ?? false,
    include: (secondaries?.include ?? []).map(toSubpath),
    exclude: (secondaries?.exclude ?? []).map(toSubpath),
  };
}

interface PackageExports {
  explicit: string[];
  wildcards: { key: string; target: string }[];
}

export interface ResolveContext {
  io: FileReaderPort;
  repo: PackageJsonRepository;
  platform: 'browser' | 'node';
}

interface ListContext extends ResolveContext {
  io: FileReaderPort & GlobPort;
}

// see docs/architecture/shared-packages.md#entry-points
export function listSecondaries(
  name: string,
  packageJson: string,
  policy: NormalizedSecondaries & { glob: boolean },
  ctx: ListContext
): string[] {
  const exports = readExports(ctx.repo.readJson(packageJson)['exports'], ctx.platform);
  const libPath = path.dirname(packageJson);
  const listed = new Set(['.', ...exports.explicit]);
  if (policy.glob) {
    for (const wildcard of exports.wildcards) {
      expand(wildcard, libPath, ctx.io).forEach(subpath => listed.add(subpath));
    }
  }
  const isExcluded = (subpath: string) =>
    policy.exclude.some(pattern => matchesWildcard(subpath, pattern));
  const included = policy.include.filter(pattern => !isExcluded(pattern));
  for (const subpath of included.filter(pattern => !pattern.includes('*'))) {
    if (!listed.has(subpath) && !resolves(name, subpath, packageJson, ctx)) {
      throw new Error(
        `secondaries.include of '${name}' names '${subpath}', which does not resolve in ` +
          `${packageJson}. Name an entry point the package exports.`
      );
    }
    listed.add(subpath);
  }
  for (const pattern of included.filter(pattern => pattern.includes('*'))) {
    if (![...listed].some(subpath => matchesWildcard(subpath, pattern))) {
      logger.warn(
        `secondaries.include of '${name}' has '${pattern}', which matches no listed entry point ` +
          `(glob: true lists the files under a wildcard export).`
      );
    }
  }
  // A full name is the likely mistake. Any other path may come from a base cfg, for another package.
  for (const subpath of policy.exclude.filter(path => path.startsWith(`${name}/`))) {
    if (subpath.includes('*') || resolves(name, subpath, packageJson, ctx)) continue;
    logger.warn(
      `secondaries.exclude of '${name}' has '${subpath}'. Paths are relative to the package: ` +
        `'${subpath.slice(name.length + 1)}', not '${subpath}'.`
    );
  }
  return [...listed].filter(subpath => !isExcluded(subpath));
}

function readExports(exports: unknown, platform: 'browser' | 'node'): PackageExports {
  const result: PackageExports = { explicit: [], wildcards: [] };
  if (!exports || typeof exports !== 'object' || Array.isArray(exports)) return result;
  const map = exports as Record<string, ExportEntry>;
  for (const key of Object.keys(map)) {
    if (key === '.' || key === './package.json' || !key.startsWith('./')) continue;
    if (key.includes('*')) {
      const target = resolvedTarget(map[key], platform);
      if (target) result.wildcards.push({ key: key.slice(2), target });
    } else if (isScriptFile(defaultEntry(map[key]))) {
      result.explicit.push(key.slice(2));
    }
  }
  return result;
}

function resolvedTarget(entry: ExportEntry, platform: 'browser' | 'node'): string | null {
  const info = findOptimalExport(
    entry,
    { entryPoint: '', packageName: '', version: '', esm: false },
    platform
  );
  return info && info !== NOT_EXPORTED ? toPosix(info.entryPoint) : null;
}

function expand(
  { key, target }: PackageExports['wildcards'][number],
  libPath: string,
  io: GlobPort
): string[] {
  return resolvePackageJsonExportsWildcardCore(io, key, target, libPath)
    .filter(({ value }) => isScriptFile(value))
    .map(({ key: subpath }) => subpath);
}

const resolves = (name: string, subpath: string, packageJson: string, ctx: ResolveContext) =>
  !unresolvable(subpath === '.' ? name : `${name}/${subpath}`, packageJson, ctx);

// Null when the specifier names a file; one with a query (`lib/x?raw`) never does.
export function unresolvable(
  specifier: string,
  packageJson: string,
  { io, repo, platform }: ResolveContext
): Unpublished['reason'] | null {
  const { exports } = repo.readJson(packageJson) as { exports?: ExportEntry };
  if (leavesOut(exports, subpathOf(specifier))) return 'unexported';
  const info = resolveInstalledPackageInfo(repo, specifier, packageJson, platform);
  if (info === NOT_EXPORTED) return 'unexported';
  return info && resolveModuleFile(io, info.entryPoint) ? null : 'unresolved';
}

const isScriptFile = (file: string | undefined): boolean => !!file && /\.(m|c)?js$/.test(file);

// Only tells a script from an asset, so it ignores the platform.
function defaultEntry(entry: ExportEntry): string | undefined {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
  const conditions = entry as Record<string, ExportEntry>;
  if (!conditions['default'] && !conditions['import']) return undefined;
  for (const condition of ['default', 'import', 'require']) {
    const value = conditions[condition];
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = value as Record<string, ExportEntry>;
      const inner = nested[condition] ?? nested['default'];
      if (typeof inner === 'string') return inner;
    }
  }
  return undefined;
}
