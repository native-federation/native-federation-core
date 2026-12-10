import { logger } from '../logger.js';
import { sharedPackageJsonRepository } from '../io/package-json-repository.js';
import type {
  PackageInfo,
  PackageJsonRepository,
} from '../../domain/utils/package-json.contract.js';
import { resolveInstalledPackageInfo } from './entry-point-resolver.js';
import { NOT_EXPORTED } from './exports-resolver.js';
import { inferPackageFromSecondary, subpathOf } from '../normalize.js';

export { sharedPackageJsonRepository } from '../io/package-json-repository.js';
export type { PackageInfo } from '../../domain/utils/package-json.contract.js';

// `packageJson` is the package's own, as normalize recorded it; absent on a custom entry.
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
    logger.warn(
      `Exclude it with secondaries: { exclude: ['${subpathOf(packageName)}'] } on '${pkg}', or remove '${pkg}' from shared`
    );
    return null;
  }

  logger.warn('No meta data found for shared lib ' + packageName);
  logger.warn(
    "If you don't need this package, leave it out with fromPackageJson(...).skip([...]) or move it into devDependencies in your package.json"
  );
  return null;
}

// Per package, from its package.json (see
// docs/architecture/package-resolution.md#reading-the-package); '' on a custom entry.
export function installedVersions(
  shared: Record<string, { packageJson?: string }>,
  repo: PackageJsonRepository = sharedPackageJsonRepository
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(shared).map(([name, { packageJson }]) => [
      name,
      packageJson ? ((repo.readJson(packageJson)['version'] as string | undefined) ?? '') : '',
    ])
  );
}

export function findDepPackageJson(
  packageName: string,
  projectRoot: string,
  repo: PackageJsonRepository = sharedPackageJsonRepository
): string | null {
  return repo.findDepPackageJson(packageName, projectRoot);
}
