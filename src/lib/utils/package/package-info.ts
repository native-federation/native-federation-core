import { logger } from '../logger.js';
import { sharedPackageJsonRepository } from '../io/package-json-repository.js';
import type {
  PackageInfo,
  PackageJsonRepository,
} from '../../domain/utils/package-json.contract.js';
import { resolveInstalledPackageInfo } from './entry-point-resolver.js';
import { NOT_EXPORTED } from './exports-resolver.js';
import { inferPackageFromSecondary } from '../normalize.js';

export { sharedPackageJsonRepository } from '../io/package-json-repository.js';
export type { PackageInfo } from '../../domain/utils/package-json.contract.js';

// `packageJson` is the package's own, as normalize recorded it; absent when it is not installed.
export function getPackageInfo(
  packageName: string,
  packageJson: string | undefined,
  repo: PackageJsonRepository,
  platform: 'browser' | 'node'
): PackageInfo | null {
  const info = packageJson
    ? resolveInstalledPackageInfo(repo, packageName, packageJson, platform)
    : null;
  if (info && info !== NOT_EXPORTED) return info;

  if (info === NOT_EXPORTED) {
    logger.warn(
      `No meta data found for shared lib ${packageName}: its package.json exports blocks this entry point`
    );
    const pkg = inferPackageFromSecondary(packageName);
    const subpath = packageName === pkg ? '.' : packageName.slice(pkg.length + 1);
    logger.warn(
      `Exclude it with secondaries: { exclude: ['${subpath}'] } on '${pkg}', or remove '${pkg}' from shared`
    );
    return null;
  }

  logger.warn('No meta data found for shared lib ' + packageName);
  logger.warn(
    "If you don't need this package, leave it out with fromPackageJson(...).skip([...]) or move it into devDependencies in your package.json"
  );
  return null;
}

// One read per package.json: a secondary gets its root's version (see
// docs/architecture/package-resolution.md#reading-the-package); '' when not installed.
export function installedVersions(
  shared: Record<string, { packageJson?: string }>,
  repo: PackageJsonRepository = sharedPackageJsonRepository
): Record<string, string> {
  const byFile = new Map<string, string>();
  const result: Record<string, string> = {};

  for (const [packageName, { packageJson }] of Object.entries(shared)) {
    if (packageJson && !byFile.has(packageJson)) {
      byFile.set(packageJson, (repo.readJson(packageJson)['version'] as string | undefined) ?? '');
    }
    result[packageName] = packageJson ? byFile.get(packageJson)! : '';
  }

  return result;
}

export function findDepPackageJson(
  packageName: string,
  projectRoot: string,
  repo: PackageJsonRepository = sharedPackageJsonRepository
): string | null {
  return repo.findDepPackageJson(packageName, projectRoot);
}
