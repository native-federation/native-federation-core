import type { SharedInfo } from '../../domain/core/federation-info.contract.js';
import type { NormalizedMappingPackage } from '../../domain/config/federation-config.contract.js';

export type MappingRecord = Omit<SharedInfo, 'packageName' | 'outFileName' | 'dev'>;

export function mappingRecord(pkg: NormalizedMappingPackage): MappingRecord {
  return {
    requiredVersion: pkg.requiredVersion,
    singleton: pkg.singleton,
    strictVersion: pkg.strictVersion,
    version: pkg.version,
    ...(pkg.shareScope && { shareScope: pkg.shareScope }),
    ...(pkg.preload && { preload: true }),
  };
}
