import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedDependencyConfig } from '../../domain/config/dependency-config.contract.js';
import { sharedBundleOf } from '../../utils/normalize.js';

export interface SharedBundlePlan {
  bundleName: string;
  platform: 'browser' | 'node';
  chunks: boolean;
  entries: Record<string, NormalizedDependencyConfig>;
  bareImports: string[];
  keys: string[];
  kind: 'shared' | 'separate';
}

type SplitSharedResult = {
  sharedServer: Record<string, NormalizedDependencyConfig>;
  sharedBrowser: Record<string, NormalizedDependencyConfig>;
  separateBrowser: Record<string, NormalizedDependencyConfig>;
  separateServer: Record<string, NormalizedDependencyConfig>;
};

export function splitShared(shared: Record<string, NormalizedDependencyConfig>): SplitSharedResult {
  const sharedServer: Record<string, NormalizedDependencyConfig> = {};
  const sharedBrowser: Record<string, NormalizedDependencyConfig> = {};
  const separateBrowser: Record<string, NormalizedDependencyConfig> = {};
  const separateServer: Record<string, NormalizedDependencyConfig> = {};

  for (const key in shared) {
    const obj = shared[key];
    if (obj?.platform === 'node') {
      if (obj.build === 'default') sharedServer[key] = obj;
      else separateServer[key] = obj;
    } else if (obj?.platform === 'browser') {
      if (obj.build === 'default') sharedBrowser[key] = obj;
      else separateBrowser[key] = obj;
    }
  }

  return { sharedBrowser, sharedServer, separateBrowser, separateServer };
}

interface SeparateGroup {
  entries: Record<string, NormalizedDependencyConfig>;
  chunks?: boolean;
  ownPackage?: string;
}

function planSeparate(
  separate: Record<string, NormalizedDependencyConfig>,
  platform: 'browser' | 'node',
  bareImports: string[],
  globalChunks: boolean
): SharedBundlePlan[] {
  const grouped: Record<string, SeparateGroup> = {};

  for (const [key, shared] of Object.entries(separate)) {
    const { bundleName, ownPackage } = sharedBundleOf(key, shared);
    const group = (grouped[bundleName] ??= { entries: {}, ownPackage });
    group.entries[key] = shared;
    // Until 5.0 a disagreement only warns (normalizeShared), and the first value wins.
    group.chunks ??= shared.chunks;
  }

  return Object.entries(grouped).map(([bundleName, { entries, chunks, ownPackage }]) => ({
    bundleName,
    platform,
    chunks: chunks ?? globalChunks,
    entries,
    // The package and its own subpaths are what this bundle builds; 'react-dom' is not 'react's.
    // A pool keeps them all, like the combined bundle.
    bareImports:
      ownPackage === undefined
        ? bareImports
        : bareImports.filter(e => e !== ownPackage && !e.startsWith(ownPackage + '/')),
    keys: Object.keys(entries),
    kind: 'separate',
  }));
}

/** Single source of truth for package → bundle(name) mapping, shared by the initial
 *  build and the watch rebuild so both target the same cache entries. */
export function planSharedBundles(
  config: NormalizedFederationConfig,
  bareImports: string[]
): SharedBundlePlan[] {
  const { sharedBrowser, sharedServer, separateBrowser, separateServer } = splitShared(
    config.shared
  );

  const plans: SharedBundlePlan[] = [];

  if (Object.keys(sharedBrowser).length > 0) {
    plans.push({
      bundleName: 'browser-shared',
      platform: 'browser',
      chunks: config.chunks,
      entries: sharedBrowser,
      bareImports,
      keys: Object.keys(sharedBrowser),
      kind: 'shared',
    });
  }
  if (Object.keys(sharedServer).length > 0) {
    plans.push({
      bundleName: 'node-shared',
      platform: 'node',
      chunks: config.chunks,
      entries: sharedServer,
      bareImports,
      keys: Object.keys(sharedServer),
      kind: 'shared',
    });
  }

  plans.push(...planSeparate(separateBrowser, 'browser', bareImports, config.chunks));
  plans.push(...planSeparate(separateServer, 'node', bareImports, config.chunks));

  return plans;
}
