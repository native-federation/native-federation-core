import * as path from 'path';
import type {
  FederationInfo,
  ArtifactInfo,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import { normalize } from '../../utils/normalize.js';
import { packageRecord } from './shared-record.js';
import {
  versionMappingPackages,
  type VersionedMappingPackage,
} from '../../config/mapping-version.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';

/**
 * Derives the `remoteEntry.json` payload from the config and the entry files in the federation
 * cache: one record per package with a built entry, in config order. Shared by the initial build
 * and the watch rebuild.
 */
export function assembleFederationInfo(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  artifactInfo: ArtifactInfo,
  io: FileReaderPort = nodeIo
): FederationInfo {
  const federationCache = fedOptions.federationCache;

  const records = <P extends Parameters<typeof packageRecord>[1]>(
    packages: Record<string, P>,
    files: PackageFiles = {},
    extra?: (pkg: P, entries: Record<string, string>) => Partial<SharedInfo>
  ): SharedInfo[] =>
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
  const versions = federationCache.sharedVersions ?? {};
  const shared = Object.fromEntries(
    Object.entries(config.shared).map(([name, pkg]) => [name, { ...pkg, ...versions[name]! }])
  );
  const mappings = versionMappingPackages(io, config.sharedMappings, fedOptions.workspaceRoot);
  // The first built entry's source; normalized twice, as Windows dev builds always were.
  const devOf = fedOptions.dev
    ? (pkg: VersionedMappingPackage, entries: Record<string, string>) => ({
        dev: { entryPoint: normalize(path.normalize(pkg.entryPoints[Object.keys(entries)[0]!]!)) },
      })
    : undefined;

  const federationInfo: FederationInfo = {
    $version: 'v5',
    name: config.name,
    ...(config.version && { version: config.version }),
    shared: [
      ...records(shared, federationCache.sharedEntryFiles),
      ...records(mappings, federationCache.mappingEntryFiles, devOf),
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
