import type {
  NormalizedFederationConfig,
  NormalizedMappingPackage,
  NormalizedSharedMappingsConfig,
} from '../../domain/config/federation-config.contract.js';
import { mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
import { assertOneScope, bundleChunks, bundleNameClash } from './shared-bundle-plan.js';

// The exposed build's name is hard-coded in the orchestrator, which registers it for every remote.
export const EXPOSED_BUNDLE = 'mapping-or-exposed';

export interface MappingBundlePlan {
  bundleName: string;
  chunks: boolean;
  // One package, the several of a pool, or every one with `build: 'all'`.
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
  const bundles = new Map<string, NormalizedSharedMappingsConfig>();
  for (const [name, pkg] of Object.entries(config.sharedMappings)) {
    const bundleName = mappingBundleOf(name, pkg);
    // Only a hash collision throws.
    const other = taken.get(bundleName);
    if (other !== undefined && !buildTogether(config.sharedMappings[other], pkg)) {
      throw bundleNameClash(bundleName, [other, name]);
    }
    taken.set(bundleName, name);
    bundles.set(bundleName, { ...bundles.get(bundleName), [name]: pkg });
  }
  return [...bundles].map(([bundleName, packages]) => {
    if (Object.values(packages)[0]!.build === 'pool') assertOneScope(bundleName, packages);
    return { bundleName, chunks: bundleChunks(bundleName, packages), packages };
  });
}

// `a` is undefined when a shared package has the name.
function buildTogether(
  a: NormalizedMappingPackage | undefined,
  b: NormalizedMappingPackage
): boolean {
  return a?.build === b.build && (b.build === 'all' || (b.build === 'pool' && a?.pool === b.pool));
}
