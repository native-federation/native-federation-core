import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { mappingEntries } from '../../config/mapping-utils.js';
import { sharedEntries } from '../../config/shared-entries.js';

export function getBareImports(config: NormalizedFederationConfig): string[] {
  const shared = Object.keys(sharedEntries(config.shared));
  const sharedMappings = mappingEntries(config.sharedMappings).map(e => e.specifier);
  const bareImports = [...shared, ...sharedMappings, ...config.externals];
  return bareImports;
}
