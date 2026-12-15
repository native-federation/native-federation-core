import type { FederationInfo } from '../../domain/core/federation-info.contract.js';
import { runExposedAndMappings, startExposedAndMappingRun } from './bundle-exposed-and-mappings.js';
import { getBuildAdapter } from './build-adapter.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import { logger } from '../../utils/logger.js';
import { AbortedError } from '../../utils/errors.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { planSharedBundles } from './shared-bundle-plan.js';
import { executeSharedBundlePlans } from './build-for-federation.js';
import { finalizeFederationBuild } from './finalize-federation-build.js';
import { affectedSharedKeys, resolveSharedPackageDirs } from './resolve-shared-dirs.js';
import { cacheEntryCore } from '../cache/cache-persistence.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import type { IoPort } from '../../domain/utils/io-port.contract.js';
import type { SelectionPaths } from './select-islands.js';

export async function rebuildForFederation(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  bareImports: string[],
  modifiedFiles: string[],
  signal?: AbortSignal
): Promise<FederationInfo> {
  return rebuildForFederationCore(config, fedOptions, bareImports, modifiedFiles, { signal });
}

export async function rebuildForFederationCore(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  bareImports: string[],
  modifiedFiles: string[],
  { signal, isNew }: { signal?: AbortSignal; isNew?: SelectionPaths['isNew'] }
): Promise<FederationInfo> {
  const run = startExposedAndMappingRun(config, fedOptions, modifiedFiles);
  await rebuildAffectedShared(config, fedOptions, bareImports, modifiedFiles, signal);

  logger.info('Rebuilding the islands a change reaches');
  const start = process.hrtime();

  const artifactInfo = await runExposedAndMappings(
    { adapter: getBuildAdapter(), io: nodeIo, isNew },
    config,
    fedOptions,
    run,
    bareImports,
    modifiedFiles,
    signal
  );
  logger.measure(start, 'To rebuild the islands a change reaches.');

  if (signal?.aborted)
    throw new AbortedError('[rebuildForFederation] After exposed-and-mappings bundle');

  return finalizeFederationBuild(config, fedOptions, artifactInfo, { fullReport: false });
}

/**
 * When a modified file belongs to a shared package (e.g. npm-linked dev dep),
 * re-bundle the affected bundle(s); unchanged bundles hit their cache. No package touched → no-op.
 */
export async function rebuildAffectedShared(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  bareImports: string[],
  modifiedFiles: string[],
  signal?: AbortSignal,
  io: IoPort = nodeIo
): Promise<void> {
  const federationCache = fedOptions.federationCache;
  // The last run did not complete, so it is re-run whatever changed since.
  const incomplete = federationCache.sharedRunIncomplete === true;
  if (modifiedFiles.length === 0 && !incomplete) return;

  const plans = planSharedBundles(config, bareImports);
  if (plans.length === 0) return;

  const dirs = resolveSharedPackageDirs(config, io);
  const affected = affectedSharedKeys(modifiedFiles, dirs, io);
  const affectedPlans = plans.filter(p => Object.keys(p.packages).some(n => affected.has(n)));
  if (affectedPlans.length === 0 && !incomplete) return;

  // Authoritative, modifiedFiles-driven invalidation. bundleShared already misses
  // its cache when the content-signal changes, but that signal is an mtime heuristic;
  // clearing here covers the cases it can miss (mtime granularity, a deleted file).
  for (const plan of affectedPlans) {
    logger.info(`Detected change in linked shared package(s); re-bundling '${plan.bundleName}'.`);
    cacheEntryCore(io, federationCache.cachePath, plan.bundleName, fedOptions.dev).clear();
  }

  await executeSharedBundlePlans(plans, config, fedOptions, signal);
}
