import type {
  NormalizedFederationConfig,
  NormalizedSharedMappingsConfig,
} from '../../domain/config/federation-config.contract.js';
import { mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
import { bundleChunks, bundleNameClash } from './shared-bundle-plan.js';

// The exposed build's name is hard-coded in the orchestrator, which registers it for every remote.
export const EXPOSED_BUNDLE = 'mapping-or-exposed';

export interface MappingBundlePlan {
  bundleName: string;
  chunks: boolean;
  // Always one package: a mapping package is never pooled.
  packages: NormalizedSharedMappingsConfig;
}

// Every mapping and exposed bundle a run may build, mappings first.
export function islandNames(plans: readonly MappingBundlePlan[]): string[] {
  return [...plans.map(plan => plan.bundleName), EXPOSED_BUNDLE];
}

/** Single source of truth for mapping package -> bundle(name), the counterpart of
 *  `planSharedBundles`. */
export function planMappingBundles(config: NormalizedFederationConfig): MappingBundlePlan[] {
  // Adapters key a bundle by its name alone, so a mapping may not take a shared bundle's either.
  const taken = new Map(
    Object.entries(config.shared).map(([name, pkg]) => [
      sharedBundleOf(name, pkg, config.platform),
      name,
    ])
  );
  return Object.entries(config.sharedMappings).map(([name, pkg]) => {
    const bundleName = mappingBundleOf(name);
    // Only a hash collision gets here.
    const other = taken.get(bundleName);
    if (other !== undefined) throw bundleNameClash(bundleName, [other, name]);
    taken.set(bundleName, name);
    const packages = { [name]: pkg };
    return { bundleName, chunks: bundleChunks(bundleName, packages), packages };
  });
}
