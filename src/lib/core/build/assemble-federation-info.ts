import type { ArtifactInfo, SharedInfo } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import { type DenseFederationInfo, densifyExternals } from '../output/densify-externals.js';
import { alignPackageVersions } from '../output/align-package-versions.js';
import { mappingEntries } from '../../config/mapping-utils.js';
import { sharedEntries } from '../../config/shared-entries.js';

/**
 * Derives the `remoteEntry.json` payload from the populated federation cache. Shared by the initial
 * build and the watch rebuild.
 */
export function assembleFederationInfo(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  artifactInfo: ArtifactInfo
): DenseFederationInfo {
  const federationCache = fedOptions.federationCache;

  const mappingPackages = new Map(
    mappingEntries(config.sharedMappings).map(e => [e.specifier, e.packageName])
  );
  const packageOf = new Map([
    ...Object.entries(sharedEntries(config.shared)).map(
      ([key, e]) => [key, e.packageName] as const
    ),
    ...mappingPackages,
  ]);
  // Scope before densify: shareScope is part of the grouping signature, so an entry inheriting the
  // default must carry it already or it splits from a sibling that set the same scope explicitly.
  const shared = applyShareScope(
    [
      ...alignPackageVersions(federationCache.shared, name => packageOf.get(name)!),
      ...alignPackageVersions(artifactInfo.mappings, name => mappingPackages.get(name)!),
    ],
    config.shareScope
  );

  const federationInfo: DenseFederationInfo = {
    name: config.name,
    shared: densifyExternals(shared, name => packageOf.get(name)!),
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

/**
 * Copies rather than mutating: cached shared records outlive a single build, and shared mappings are
 * described anew on every rebuild, so an in-place default would apply to one group and not the
 * other.
 */
function applyShareScope(shared: SharedInfo[], shareScope: string | undefined): SharedInfo[] {
  if (!shareScope) return shared;
  return shared.map(record => (record.shareScope ? record : { ...record, shareScope }));
}
