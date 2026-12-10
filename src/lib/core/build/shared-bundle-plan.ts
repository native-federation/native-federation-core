import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedSharedDependenciesConfig } from '../../domain/config/dependency-config.contract.js';
import { sharedBundleOf } from '../../utils/normalize.js';
import { quotedList as listed } from '../../utils/format-list.js';

export interface SharedBundlePlan {
  bundleName: string;
  platform: 'browser' | 'node';
  chunks: boolean;
  // One package, or several for a pool or two names that spell one bundle name.
  packages: NormalizedSharedDependenciesConfig;
  bareImports: string[];
}

/** Single source of truth for package → bundle(name) mapping, shared by the initial
 *  build and the watch rebuild so both target the same cache entries. */
export function planSharedBundles(
  config: NormalizedFederationConfig,
  bareImports: string[]
): SharedBundlePlan[] {
  const bundles = new Map<string, NormalizedSharedDependenciesConfig>();
  for (const [name, pkg] of Object.entries(config.shared)) {
    const bundleName = sharedBundleOf(name, pkg);
    bundles.set(bundleName, { ...bundles.get(bundleName), [name]: pkg });
  }

  return [...bundles].map(([bundleName, packages]) => {
    const names = Object.keys(packages);
    const first = packages[names[0]!]!;
    const chunks = bundleChunks(bundleName, packages, config.chunks);
    // A package's own names are what its bundle builds; an external, a mapping or another key under
    // its name stays bare. A pool, two packages in one bundle, or a bundle without chunks keeps
    // every name bare, so no entry point inlines a sibling.
    const own =
      names.length === 1 && first.build !== 'pool' && chunks
        ? new Set([names[0]!, ...Object.keys(first.entryPoints)])
        : undefined;
    return {
      bundleName,
      platform: first.platform,
      chunks,
      packages,
      bareImports: own === undefined ? bareImports : bareImports.filter(e => !own.has(e)),
    };
  });
}

// A bundle takes one chunks setting, so its packages must agree (D67); unset takes the global.
export function bundleChunks(
  bundleName: string,
  packages: Record<string, { chunks?: boolean }>,
  fallback: boolean
): boolean {
  const setting = Object.entries(packages).filter(([, pkg]) => pkg.chunks !== undefined);
  if (new Set(setting.map(([, pkg]) => pkg.chunks)).size > 1) {
    throw new Error(
      `Packages ${listed(setting.map(([name]) => name))} are built in one bundle, ` +
        `'${bundleName}', but set different chunks; set the same value on all of them.`
    );
  }
  return setting[0]?.[1].chunks ?? fallback;
}
