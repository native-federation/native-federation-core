import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { mappingEntries } from '../../config/mapping-utils.js';

export function getExternals(config: NormalizedFederationConfig): string[] {
  const shared = Object.keys(config.shared);
  const sharedMappings = mappingEntries(config.sharedMappings).map(e => e.specifier);
  const externals = [...shared, ...sharedMappings, ...config.externals];
  return externals;
}
