import type { SharedInfo } from '../../domain/core/federation-info.contract.js';
import type { ResolvedMappingPackage } from '../../domain/config/federation-config.contract.js';
import type { AutoRequiredOptions } from '../../domain/config/dependency-config.contract.js';
import { applyAutoRequiredOptions } from '../../config/version-lookup.js';

export type MappingRecord = Omit<SharedInfo, 'packageName' | 'outFileName' | 'dev'>;

export function mappingRecord(pkg: ResolvedMappingPackage): MappingRecord {
  return {
    requiredVersion: mappingRequiredVersion(pkg.requiredVersion, pkg.version),
    singleton: pkg.singleton,
    strictVersion: pkg.strictVersion,
    version: pkg.version,
    ...(pkg.shareScope && { shareScope: pkg.shareScope }),
    ...(pkg.pool && { pool: pkg.pool }),
    ...(pkg.preload && { preload: true }),
  };
}

// '~' stays the default range for a mapping; see README 'Configuring shared mappings'. An empty
// string means 'auto', as for a shared package.
function mappingRequiredVersion(
  cfg: string | AutoRequiredOptions | undefined,
  version: string
): string {
  if (typeof cfg === 'string' && cfg !== 'auto' && cfg !== '') return cfg;
  const range = typeof cfg === 'object' ? cfg?.range : undefined;
  return applyAutoRequiredOptions(version, { range: range ?? '~' });
}
