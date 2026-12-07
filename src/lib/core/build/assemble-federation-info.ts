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
  const packageOf = lookup(
    new Map([
      ...Object.entries(sharedEntries(config.shared)).map(
        ([key, e]) => [key, e.packageName] as const
      ),
      ...mappingPackages,
    ])
  );
  // Scope before densify: shareScope is part of the grouping signature, so an entry inheriting the
  // default must carry it already or it splits from a sibling that set the same scope explicitly.
  const shared = applyShareScope(
    [
      ...alignPackageVersions(federationCache.shared, packageOf),
      ...alignPackageVersions(artifactInfo.mappings, lookup(mappingPackages)),
    ],
    config.shareScope
  );

  const federationInfo: DenseFederationInfo = {
    name: config.name,
    shared: densifyExternals(shared, packageOf),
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

// A built entry point the config does not list would otherwise group under `undefined`.
const lookup =
  (packages: ReadonlyMap<string, string>) =>
  (specifier: string): string => {
    const packageName = packages.get(specifier);
    if (packageName === undefined) {
      throw new Error(
        `'${specifier}' was built, but no shared package or mapping in the normalized config ` +
          'lists it, so remoteEntry.json cannot group it under its package.'
      );
    }
    return packageName;
  };

/**
 * Copies rather than mutating: cached shared records outlive a single build, and shared mappings are
 * described anew on every rebuild, so an in-place default would apply to one group and not the
 * other.
 */
function applyShareScope(shared: SharedInfo[], shareScope: string | undefined): SharedInfo[] {
  if (!shareScope) return shared;
  return shared.map(record => (record.shareScope ? record : { ...record, shareScope }));
}
