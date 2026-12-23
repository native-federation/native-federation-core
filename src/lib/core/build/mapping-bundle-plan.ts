import type {
  NormalizedFederationConfig,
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
    const joined = bundles.get(bundleName);
    const first = joined && Object.values(joined)[0]!;
    const joins =
      first?.build === pkg.build &&
      (pkg.build === 'all' || (pkg.build === 'pool' && first?.pool === pkg.pool));
    // Only a hash collision throws.
    const other = taken.get(bundleName);
    if (other !== undefined && !joins) throw bundleNameClash(bundleName, [other, name]);
    taken.set(bundleName, name);
    // Under 'all' an unset `chunks` is `true`: one library's `false` would copy the private files
    // of the others into each of their entry points.
    const member = pkg.build === 'all' ? { chunks: true, ...pkg } : pkg;
    bundles.set(bundleName, { ...joined, [name]: member });
  }
  return [...bundles].map(([bundleName, packages]) => {
    if (Object.values(packages)[0]!.build === 'pool') assertOneScope(bundleName, packages);
    return { bundleName, chunks: bundleChunks(bundleName, packages), packages };
  });
}
