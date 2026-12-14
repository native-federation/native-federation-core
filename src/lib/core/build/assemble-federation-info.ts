import * as path from 'path';
import type { ArtifactInfo, DenseSharedInfo } from '../../domain/core/federation-info.contract.js';
import type {
  NormalizedFederationConfig,
  NormalizedMappingPackage,
} from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import type { DenseFederationInfo } from '../output/write-federation-info.js';
import { normalize } from '../../utils/normalize.js';
import { packageRecord } from './shared-record.js';

/**
 * Derives the `remoteEntry.json` payload from the config and the entry files in the federation
 * cache: one record per package with a built entry, in config order. Shared by the initial build
 * and the watch rebuild.
 */
export function assembleFederationInfo(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  artifactInfo: ArtifactInfo
): DenseFederationInfo {
  const federationCache = fedOptions.federationCache;

  const records = <P extends Parameters<typeof packageRecord>[1]>(
    packages: Record<string, P>,
    files: PackageFiles = {},
    extra?: (pkg: P, entries: Record<string, string>) => Partial<DenseSharedInfo>
  ): DenseSharedInfo[] =>
    Object.entries(packages).flatMap(([name, pkg]) =>
      Object.hasOwn(files, name)
        ? [
            {
              ...packageRecord(name, pkg, files[name]!),
              ...extra?.(pkg, files[name]!),
            },
          ]
        : []
    );
  // The first built entry's source; normalized twice, as Windows dev builds always were.
  const devOf = fedOptions.dev
    ? (pkg: NormalizedMappingPackage, entries: Record<string, string>) => ({
        dev: { entryPoint: normalize(path.normalize(pkg.entryPoints[Object.keys(entries)[0]!]!)) },
      })
    : undefined;

  const federationInfo: DenseFederationInfo = {
    name: config.name,
    chunkImportPrefix: config.chunkNames.importPrefix,
    shared: [
      ...records(config.shared, federationCache.sharedEntryFiles),
      ...records(config.sharedMappings, federationCache.mappingEntryFiles, devOf),
    ],
    exposes: artifactInfo.exposes,
    buildNotificationsEndpoint: fedOptions.dev ? fedOptions.buildNotificationsEndpoint : undefined,
  };

  if (config.features.integrityHashes) {
    federationInfo.integrity = {
      ...(federationCache.integrity ?? {}),
      ...(artifactInfo.integrity ?? {}),
    };
  }

  return federationInfo;
}
