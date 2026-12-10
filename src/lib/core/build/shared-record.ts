import type {
  NormalizedDependencyConfig,
  NormalizedSharedPackage,
} from '../../domain/config/dependency-config.contract.js';
import type { DenseSharedInfo } from '../../domain/core/federation-info.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { getPackageInfo, type PackageInfo } from '../../utils/package/package-info.js';

// A custom entry bundles its own file; an installed package resolves each entry point.
export function packageEntryPoints(
  pkg: NormalizedSharedPackage,
  repo: PackageJsonRepository,
  platform: 'browser' | 'node'
): PackageInfo[] {
  const { packageInfo } = pkg;
  return Object.keys(pkg.entryPoints).flatMap(key =>
    packageInfo
      ? [{ packageName: key, ...packageInfo }]
      : (getPackageInfo(key, pkg.packageJson, repo, platform) ?? [])
  );
}

export function packageRecord(
  name: string,
  pkg: Pick<
    NormalizedDependencyConfig,
    'requiredVersion' | 'singleton' | 'strictVersion' | 'version' | 'shareScope' | 'pool'
  > & { preload?: boolean },
  entries: Record<string, string>,
  inheritedScope: string | undefined
): DenseSharedInfo {
  const shareScope = pkg.shareScope || inheritedScope;
  return {
    requiredVersion: pkg.requiredVersion,
    singleton: pkg.singleton,
    strictVersion: pkg.strictVersion,
    version: pkg.version,
    ...(shareScope && { shareScope }),
    ...(pkg.pool && { pool: pkg.pool }),
    ...(pkg.preload && { preload: true }),
    packageName: name,
    entries,
  };
}
