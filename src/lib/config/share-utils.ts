import * as path from 'path';
import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import { logger } from '../utils/logger.js';
import type {
  AutoRequiredOptions,
  DependencyConfig,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import type { DependencySource } from './dependency-sources.js';
import { flooredTilde, isInferVersion, publishedRequiredVersion } from './version-lookup.js';
import semver from 'semver';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import type { SelectedPackages } from './select-packages.js';
import type { PlacedPackages } from './placed-packages.js';

// Where a package is looked up: the folder of the package.json that declares it, else `fallback`;
// a placed package at its own package.json.
export interface DependencyLookup {
  sources: ReadonlyMap<string, DependencySource>;
  fallback: string;
  placed: PlacedPackages;
}

// Each package's own package.json, resolved once and read by every later step.
export type PackageJsonOf = (name: string) => string | null;

const folderOf = ({ sources, fallback }: DependencyLookup, key: string): string => {
  const source = sources.get(getPkgFolder(key));
  return source ? path.dirname(source.packageJson) : fallback;
};

export function packageJsonResolver(
  lookup: DependencyLookup,
  repo: PackageJsonRepository
): PackageJsonOf {
  const byPackage = new Map<string, string | null>(lookup.placed);
  return name => {
    const pkg = getPkgFolder(name);
    if (!byPackage.has(pkg))
      byPackage.set(pkg, repo.findDepPackageJson(pkg, folderOf(lookup, pkg)));
    return byPackage.get(pkg)!;
  };
}

// The versions of what the calls selected.
export function sharePackages(
  selected: SelectedPackages,
  lookup: DependencyLookup & { packageJsonOf: PackageJsonOf },
  repo: PackageJsonRepository
): Record<string, SharedEntryConfig> {
  const warned = new Set<string>();
  return Object.fromEntries(
    [...selected].map(([key, cfg]) => [key, withVersions(key, cfg, lookup, repo, warned)])
  );
}

function withVersions(
  key: string,
  { requiredVersion: requiredVersionCfg, ...rest }: DependencyConfig,
  lookup: DependencyLookup & { packageJsonOf: PackageJsonOf },
  repo: PackageJsonRepository,
  warned: Set<string>
): SharedEntryConfig {
  const shareObject: DependencyConfig = {
    ...rest,
    ...(typeof requiredVersionCfg === 'string' && {
      requiredVersion: requiredVersionCfg,
    }),
  };

  if (
    requiredVersionCfg === 'auto' ||
    (isInferVersion() && typeof requiredVersionCfg === 'undefined') ||
    typeof requiredVersionCfg === 'object' ||
    (requiredVersionCfg?.length ?? 1) < 1
  ) {
    const isAutoObject = typeof requiredVersionCfg === 'object';
    const range = isAutoObject ? requiredVersionCfg.range : undefined;

    const explicitVersion = isAutoObject
      ? (requiredVersionCfg.version ?? shareObject.version)
      : undefined;
    const resolvedVersion =
      explicitVersion && explicitVersion !== 'auto' ? explicitVersion : undefined;

    // raw already carries the explicit version, if any — no need to pass it again below.
    const raw =
      resolvedVersion ??
      lookup.sources.get(getPkgFolder(key))?.range ??
      placedVersion(key, shareObject.version, range, lookup, repo, warned);

    shareObject.requiredVersion = publishedRequiredVersion(
      raw,
      lookup.packageJsonOf(key),
      repo,
      range ? { range } : undefined
    );

    // The declared range's floor, not the installed version: only a fallback where none is installed.
    shareObject.version = raw.replace(/^\D*/, '');
  }
  return shareObject;
}

// Normalize checked the names, so only a placed package is missing from every source. With a
// range it takes the version as it is, as a protocol value does; without one, the floored `~`.
function placedVersion(
  key: string,
  version: string | undefined,
  range: AutoRequiredOptions['range'],
  lookup: DependencyLookup & { packageJsonOf: PackageJsonOf },
  repo: PackageJsonRepository,
  warned: Set<string>
): string {
  if (version && version !== 'auto') return version;
  const packageJson = lookup.packageJsonOf(key);
  if (!packageJson) {
    throw new Error(
      `Shared package '${key}' is in no dependencies list and not installed above ` +
        `${folderOf(lookup, key)}. Install it, or place it with packageJson.`
    );
  }
  const own = semver.valid(repo.readJson(packageJson)['version']);
  if (!own) {
    throw new Error(
      `Shared package '${key}' is placed at ${packageJson}, which has no version, and no ` +
        `dependencies list declares it. Set its version.`
    );
  }
  if (range) return own;
  const name = inferPackageFromSecondary(key);
  if (!warned.has(name)) {
    warned.add(name);
    logger.warn(
      `Shared package '${name}' is placed with packageJson and no dependencies list declares ` +
        `it, so its required version is taken from its own version. Set requiredVersion to ` +
        `choose the range.`
    );
  }
  return flooredTilde(own);
}
