import type {
  NormalizedDependencyConfig,
  NormalizedSharedPackage,
  Versions,
} from '../../domain/config/dependency-config.contract.js';
import type { SharedInfo } from '../../domain/core/federation-info.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { getPackageInfo, type PackageInfo } from '../../utils/package/package-info.js';

// A custom entry bundles its own file; an installed package resolves each entry point.
export function packageEntryPoints(
  pkg: NormalizedSharedPackage,
  repo: PackageJsonRepository,
  platform: 'browser' | 'node'
): PackageInfo[] {
  const { custom } = pkg;
  return Object.keys(pkg.entryPoints).flatMap(key =>
    custom
      ? [{ packageName: key, entryPoint: custom.file, version: '', esm: custom.esm }]
      : (getPackageInfo(key, pkg.packageJson, repo, platform) ?? [])
  );
}

export function packageRecord(
  name: string,
  pkg: Pick<NormalizedDependencyConfig, 'singleton' | 'strictVersion' | 'shareScope' | 'pool'> &
    Versions & { preload?: boolean },
  entries: Record<string, string>
): SharedInfo {
  return {
    requiredVersion: pkg.requiredVersion,
    singleton: pkg.singleton,
    strictVersion: pkg.strictVersion,
    version: pkg.version,
    ...(pkg.shareScope && { shareScope: pkg.shareScope }),
    ...(pkg.pool && { pool: pkg.pool }),
    ...(pkg.preload && { preload: true }),
    packageName: name,
    entries,
  };
}
