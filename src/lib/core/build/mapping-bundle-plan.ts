import type {
  NormalizedFederationConfig,
  NormalizedSharedMappingsConfig,
} from '../../domain/config/federation-config.contract.js';
import { bundleNameOf } from '../../utils/normalize.js';
import { bundleChunks, bundleNameClash } from './shared-bundle-plan.js';

export interface MappingBundlePlan {
  bundleName: string;
  chunks: boolean;
  // Always one package: a mapping package is never pooled.
  packages: NormalizedSharedMappingsConfig;
}

/** Single source of truth for mapping package -> bundle(name), the counterpart of
 *  `planSharedBundles`. */
export function planMappingBundles(config: NormalizedFederationConfig): MappingBundlePlan[] {
  const taken = new Map<string, string>();
  return Object.entries(config.sharedMappings).map(([name, pkg]) => {
    const bundleName = bundleNameOf('mapping', name);
    // Only a hash collision gets here.
    const other = taken.get(bundleName);
    if (other !== undefined) throw bundleNameClash(bundleName, [other, name]);
    taken.set(bundleName, name);
    const packages = { [name]: pkg };
    return { bundleName, chunks: bundleChunks(bundleName, packages, config.chunks), packages };
  });
}
