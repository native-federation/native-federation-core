import * as path from 'path';
import type { SharedEntry } from '../../domain/config/dependency-config.contract.js';
import type { SharedInfo } from '../../domain/core/federation-info.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { getPackageInfo, type PackageInfo } from '../../utils/package/package-info.js';

export function sharedPackageInfos(
  sharedBundles: Record<string, SharedEntry>,
  repo: PackageJsonRepository,
  platform: 'browser' | 'node'
): PackageInfo[] {
  const inferredPackageInfos = Object.keys(sharedBundles)
    .filter(packageName => !sharedBundles[packageName]?.packageInfo)
    .map(packageName =>
      getPackageInfo(packageName, sharedBundles[packageName]!.packageJson, repo, platform)
    )
    .filter(pi => !!pi) as PackageInfo[];

  const configuredPackageInfos = Object.keys(sharedBundles)
    .filter(packageName => !!sharedBundles[packageName]?.packageInfo)
    .map(packageName => ({
      packageName,
      ...sharedBundles[packageName]?.packageInfo,
    })) as PackageInfo[];

  return [...inferredPackageInfos, ...configuredPackageInfos];
}

export function buildResult(
  packageInfos: PackageInfo[],
  sharedBundles: Record<string, SharedEntry>,
  outFileNames: string[]
) {
  return packageInfos.map(pi => {
    const shared = sharedBundles[pi.packageName];
    return {
      packageName: pi.packageName,
      outFileName: path.basename(outFileNames.shift() || ''),
      requiredVersion: shared?.requiredVersion,
      singleton: shared?.singleton,
      strictVersion: shared?.strictVersion,
      version: shared?.version,
      ...(shared?.shareScope && { shareScope: shared.shareScope }),
      ...(shared?.pool && { pool: shared.pool }),
      ...(shared?.preload && { preload: true }),
    } as SharedInfo;
  });
}
