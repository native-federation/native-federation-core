import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import { logger } from '../utils/logger.js';

// A library published as a mapping is not published from shared too (see shared-mappings.md).
export function dropMappedShared(config: NormalizedFederationConfig): NormalizedFederationConfig {
  const mapped = new Set(Object.values(config.sharedMappings));
  const dropped = Object.keys(config.shared).filter(key => mapped.has(key));
  if (dropped.length === 0) return config;

  const names = dropped.map(key => `'${key}'`).join(', ');
  logger.warn(
    `Shared externals ${names} are also shared mappings, so they are published only as mappings. Remove them from shared (fromPackageJson(...).skip([${names}])) to silence this.`
  );
  const shared = Object.fromEntries(
    Object.entries(config.shared).filter(([key]) => !mapped.has(key))
  );
  return { ...config, shared };
}
