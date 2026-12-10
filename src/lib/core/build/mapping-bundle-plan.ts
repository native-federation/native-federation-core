import type {
  NormalizedFederationConfig,
  NormalizedSharedMappingsConfig,
} from '../../domain/config/federation-config.contract.js';
import { bundleSegment } from '../../utils/normalize.js';
import { bundleChunks } from './shared-bundle-plan.js';

export interface MappingBundlePlan {
  bundleName: string;
  chunks: boolean;
  // One package, or several whose names spell one bundle name.
  packages: NormalizedSharedMappingsConfig;
}

/** Single source of truth for mapping package -> bundle(name), the counterpart of
 *  `planSharedBundles`. */
export function planMappingBundles(config: NormalizedFederationConfig): MappingBundlePlan[] {
  const bundles = new Map<string, NormalizedSharedMappingsConfig>();
  for (const [name, pkg] of Object.entries(config.sharedMappings)) {
    const bundleName = `mapping-${bundleSegment(name)}`;
    bundles.set(bundleName, { ...bundles.get(bundleName), [name]: pkg });
  }

  return [...bundles].map(([bundleName, packages]) => ({
    bundleName,
    chunks: bundleChunks(bundleName, packages, config.chunks),
    packages,
  }));
}
