import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import { flooredTilde, isInferVersion, publishedRequiredVersion } from './version-lookup.js';
import semver from 'semver';
import type { PlacedPackages } from './placed-packages.js';

// Each package's own package.json, resolved once and read by every later step.
export type PackageJsonOf = (name: string) => string | null;

// A placed package at its own package.json, every other one where the workspace root sees it.
export function packageJsonResolver(
  workspaceRoot: string,
  placed: PlacedPackages,
  repo: PackageJsonRepository
): PackageJsonOf {
  const byPackage = new Map<string, string | null>(placed);
  return name => {
    const pkg = getPkgFolder(name);
    if (!byPackage.has(pkg)) byPackage.set(pkg, repo.findDepPackageJson(pkg, workspaceRoot));
    return byPackage.get(pkg)!;
  };
}

// The versions of every package, each resolved to its package.json already.
export function sharePackages(
  packages: Iterable<[string, DependencyConfig]>,
  packageJsonOf: (name: string) => string,
  repo: PackageJsonRepository
): Record<string, SharedEntryConfig> {
  return Object.fromEntries(
    [...packages].map(([key, cfg]) => [key, withVersions(key, cfg, packageJsonOf(key), repo)])
  );
}

function withVersions(
  key: string,
  { requiredVersion, ...rest }: DependencyConfig,
  packageJson: string,
  repo: PackageJsonRepository
): SharedEntryConfig {
  if (typeof requiredVersion === 'string' && requiredVersion !== 'auto' && requiredVersion !== '') {
    return {
      ...rest,
      requiredVersion: publishedRequiredVersion(requiredVersion, packageJson, repo),
      version: rest.version ?? requiredVersion.replace(/^\D*/, ''),
    };
  }
  if (requiredVersion === undefined && !isInferVersion()) return rest;

  const range = typeof requiredVersion === 'object' ? requiredVersion.range : undefined;
  const written = typeof requiredVersion === 'object' ? requiredVersion.version : undefined;
  const explicit = written ?? rest.version;
  const raw =
    explicit && explicit !== 'auto' ? explicit : installedVersion(key, packageJson, repo, range);
  return {
    ...rest,
    requiredVersion: publishedRequiredVersion(raw, packageJson, repo, range && { range }),
    // The written or installed version's floor; only a fallback for the record's version.
    version: raw.replace(/^\D*/, ''),
  };
}

// With a range it takes the version as it is, as a protocol value does; without one, the floored `~`.
function installedVersion(
  key: string,
  packageJson: string,
  repo: PackageJsonRepository,
  range: unknown
): string {
  const own = semver.valid(repo.readJson(packageJson)['version']);
  if (!own) {
    throw new Error(
      `Shared package '${key}' resolves to ${packageJson}, which has no version. Set its ` +
        `requiredVersion.`
    );
  }
  return range ? own : flooredTilde(own);
}
