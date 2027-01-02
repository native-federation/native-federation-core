import type {
  FederationInfo,
  ArtifactInfo,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import { packageRecord } from './shared-record.js';
import { versionMappingPackages } from '../../config/mapping-version.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';

export function assembleFederationInfo(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  artifactInfo: ArtifactInfo
): FederationInfo {
  const federationCache = fedOptions.federationCache;

  const records = (
    packages: Record<string, Parameters<typeof packageRecord>[1]>,
    files: PackageFiles = {}
  ): SharedInfo[] =>
    Object.entries(packages).flatMap(([name, pkg]) =>
      Object.hasOwn(files, name)
        ? [
            {
              ...packageRecord(name, pkg, files[name]!),
              ...(fedOptions.dev && { dev: true as const }),
            },
          ]
        : []
    );
  const versions = federationCache.sharedVersions ?? {};
  const shared = Object.fromEntries(
    Object.entries(config.shared).map(([name, pkg]) => [name, { ...pkg, ...versions[name]! }])
  );
  const mappings = versionMappingPackages(nodeIo, config.sharedMappings, fedOptions.workspaceRoot);

  const federationInfo: FederationInfo = {
    $version: 'v5',
    name: config.name,
    ...(config.version && { version: config.version }),
    shared: [
      ...records(shared, federationCache.sharedEntryFiles),
      ...records(mappings, federationCache.mappingEntryFiles),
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
