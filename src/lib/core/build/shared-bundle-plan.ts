import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedSharedDependenciesConfig } from '../../domain/config/dependency-config.contract.js';
import { sharedBundleOf } from '../../utils/normalize.js';
import { quotedList as listed } from '../../utils/format-list.js';

export interface SharedBundlePlan {
  bundleName: string;
  platform: 'browser' | 'node';
  chunks: boolean;
  // One package, or the several of a pool.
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
    const bundleName = sharedBundleOf(name, pkg, config.platform);
    const taken = bundles.get(bundleName);
    // Only a hash collision gets here: a name is unique unless it is the same pool's.
    if (taken && (pkg.build !== 'pool' || Object.values(taken)[0]!.pool !== pkg.pool)) {
      throw bundleNameClash(bundleName, [...Object.keys(taken), name]);
    }
    bundles.set(bundleName, { ...taken, [name]: pkg });
  }

  return [...bundles].map(([bundleName, packages]) => {
    const names = Object.keys(packages);
    const first = packages[names[0]!]!;
    const chunks = bundleChunks(bundleName, packages);
    if (first.build === 'pool') assertOneScope(bundleName, packages);
    // A package's own names are what its bundle builds; an external, a mapping or another key under
    // its name stays bare. Two packages in one bundle, or a bundle without chunks, keeps every name
    // bare, so no entry point inlines a sibling.
    const own =
      names.length === 1 && chunks
        ? new Set([names[0]!, ...Object.keys(first.entryPoints)])
        : undefined;
    return {
      bundleName,
      platform: config.platform,
      chunks,
      packages,
      bareImports: own === undefined ? bareImports : bareImports.filter(e => !own.has(e)),
    };
  });
}

export function bundleNameClash(bundleName: string, names: string[]): Error {
  return new Error(
    `Packages ${listed(names)} get one bundle name, '${bundleName}'; rename one of them.`
  );
}

// A bundle takes one chunks setting, so its packages must agree (D67). Unset is `true`, else one
// package's `false` would silently split the private state of another.
export function bundleChunks(
  bundleName: string,
  packages: Record<string, { chunks?: boolean }>
): boolean {
  const settings = Object.entries(packages).map(([name, pkg]): [string, boolean] => [
    name,
    pkg.chunks ?? true,
  ]);
  assertAgree(bundleName, 'chunks', settings);
  return settings[0]![1];
}

// A pool is one build, so one share scope; an empty scope is the default one.
export function assertOneScope(
  bundleName: string,
  packages: Record<string, { shareScope?: string }>
): void {
  assertAgree(
    bundleName,
    'shareScope',
    Object.entries(packages).map(([name, pkg]) => [name, `'${pkg.shareScope || ''}'`])
  );
}

// A bundle is built once, so its packages agree on what it is built with (D67, D69).
function assertAgree(bundleName: string, field: string, values: [string, unknown][]): void {
  if (new Set(values.map(([, value]) => value)).size > 1) {
    throw new Error(
      `Packages ${values.map(([name, value]) => `'${name}' (${value})`).join(', ')} are built in ` +
        `one bundle, '${bundleName}', but differ in ${field}; set one value on all of them, or ` +
        `build: 'package' to keep one out.`
    );
  }
}
