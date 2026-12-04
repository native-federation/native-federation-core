import type {
  DeclaredFederationConfig,
  NormalizedFederationConfig,
  ResolvedMappingPackages,
} from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import { resolveMappingPackages } from '../mapping-utils.js';

// The declared mapping tables a fixture may set; normalize resolves them away.
type MappingTables = Partial<
  Pick<DeclaredFederationConfig, 'sharedMappingsConfig' | 'sharedMappingPackages'>
>;

// Fixtures build packages through the production step, never by hand: hand-written records drift
// from its defaults (strictVersion follows mappingVersion) and its package rule.
export function mappingPackages(
  mappings: ImportToPath,
  { sharedMappingsConfig = {}, sharedMappingPackages }: MappingTables = {},
  mappingVersion = false
): ResolvedMappingPackages {
  return resolveMappingPackages(mappings, {
    sharedMappingsConfig,
    sharedMappingPackages,
    features: { mappingVersion } as NormalizedFederationConfig['features'],
  });
}
