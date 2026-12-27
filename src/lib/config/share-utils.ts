import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type { DependencyConfig, Versions } from '../domain/config/dependency-config.contract.js';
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

// What a package provides and accepts as installed now; the config holds only what it asked for.
export function sharedVersions(
  key: string,
  {
    requiredVersion = 'auto',
    packageJson,
  }: Pick<DependencyConfig, 'requiredVersion' | 'packageJson'>,
  repo: PackageJsonRepository
): Versions {
  return resolveVersions(key, requiredVersion, () => {
    // Only a custom entry has no package.json, and it pins its version.
    const own = semver.valid(readInstalled(repo, packageJson!)['version']);
    if (own) return own;
    throw new Error(
      `Shared package '${key}' resolves to ${packageJson}, which has no exact version. Add one, or ` +
        `set requiredVersion: { version }.`
    );
  });
}

export function readInstalled(
  repo: PackageJsonRepository,
  packageJson: string
): ReturnType<PackageJsonRepository['readJson']> {
  try {
    return repo.readJson(packageJson);
  } catch (e) {
    throw new Error(`Could not read ${packageJson}: ${(e as Error).message}`, { cause: e });
  }
}
