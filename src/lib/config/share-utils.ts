import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import type {
  DependencyConfig,
  NormalizedSharedDependenciesConfig,
  RequiredVersionConfig,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import { resolveVersions, type Versions } from './required-version.js';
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
    [...packages].map(([key, { requiredVersion: asked = 'auto', ...cfg }]) => [
      key,
      { ...cfg, asked, ...versionsNow(key, asked, packageJsonOf(key), repo) },
    ])
  );
}

// Before the shared bundles run: they bundle what is installed now, so the records must name that.
export function rereadSharedVersions(
  shared: NormalizedSharedDependenciesConfig,
  repo: PackageJsonRepository
): void {
  for (const [name, pkg] of Object.entries(shared)) {
    if (pkg.asked) Object.assign(pkg, versionsNow(name, pkg.asked, pkg.packageJson!, repo));
  }
}

function versionsNow(
  key: string,
  asked: string | RequiredVersionConfig,
  packageJson: string,
  repo: PackageJsonRepository
): Versions {
  return resolveVersions(key, asked, () => {
    const own = semver.valid(readInstalled(repo, packageJson)['version']);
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
