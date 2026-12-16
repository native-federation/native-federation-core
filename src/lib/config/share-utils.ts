import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import { resolveVersions } from './required-version.js';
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
  { requiredVersion = 'auto', ...rest }: DependencyConfig,
  packageJson: string,
  repo: PackageJsonRepository
): SharedEntryConfig {
  return {
    ...rest,
    ...resolveVersions(key, requiredVersion, () => {
      const own = semver.valid(readInstalled(repo, packageJson)['version']);
      if (own) return own;
      throw new Error(
        `Shared package '${key}' resolves to ${packageJson}, which has no exact version. Add one, or ` +
          `set requiredVersion: { version }.`
      );
    }),
  };
}

function readInstalled(
  repo: PackageJsonRepository,
  packageJson: string
): ReturnType<PackageJsonRepository['readJson']> {
  try {
    return repo.readJson(packageJson);
  } catch (e) {
    throw new Error(`Could not read ${packageJson}: ${(e as Error).message}`, { cause: e });
  }
}
