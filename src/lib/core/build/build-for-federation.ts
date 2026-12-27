import type { FederationInfo } from '../../domain/core/federation-info.contract.js';
import { bundleExposedAndMappings } from './bundle-exposed-and-mappings.js';
import { bundleShared } from './bundle-shared.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { logger } from '../../utils/logger.js';
import { AbortedError } from '../../utils/errors.js';
import { createFreshRequire } from '../../utils/fresh-require.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { addSharedToCache, withStagedShared } from '../cache/federation-cache.js';
import { finalizeFederationBuild } from './finalize-federation-build.js';
import { planSharedBundles, type SharedBundlePlan } from './shared-bundle-plan.js';
import { sharedVersions } from '../../config/share-utils.js';
import { sharedPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import { prepareCache } from '../cache/cache-persistence.js';

export async function buildForFederation(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  bareImports: string[],
  signal?: AbortSignal,
  fullReport = true
): Promise<FederationInfo> {
  // 1. Setup
  logger.info('Building federation artifacts');
  logger.notice("Leave out what you don't want to share with each builder's .skip([...])");
  // Before any plan: the shared plans build in parallel.
  prepareCache(fedOptions.federationCache.cachePath);

  // 2. Shared packages
  await executeSharedBundlePlans(
    planSharedBundles(config, bareImports),
    config,
    fedOptions,
    signal
  );

  // 3. Shared mappings and exposed modules
  const start = process.hrtime();

  const artifactInfo = await bundleExposedAndMappings(
    config,
    fedOptions,
    bareImports,
    undefined,
    signal
  );
  logger.measure(start, 'Step 3) Bundling all internal libraries and exposed modules.');

  if (signal?.aborted)
    throw new AbortedError('[buildForFederation] After exposed-and-mappings bundle');

  return finalizeFederationBuild(config, fedOptions, artifactInfo, { fullReport });
}

/**
 * Bundles every shared plan in parallel and populates the federation cache. Shared by the initial
 * build and the watch rebuild.
 */
export async function executeSharedBundlePlans(
  plans: SharedBundlePlan[],
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  signal?: AbortSignal
): Promise<void> {
  await withStagedShared(fedOptions.federationCache, async staged => {
    staged.sharedVersions = Object.fromEntries(
      Object.entries(config.shared).map(([name, pkg]) => [
        name,
        sharedVersions(name, pkg, sharedPackageJsonRepository),
      ])
    );
    const start = process.hrtime();
    const evaluateModule = createFreshRequire();
    const results = await allOrFirstFailure(
      plans.map(async plan => ({
        plan,
        info: await bundleShared(plan, config, fedOptions, evaluateModule),
      }))
    );
    logger.measure(start, 'Step 2) Bundling shared packages');
    for (const { plan, info } of results) {
      addSharedToCache(staged, plan.bundleName, info);
    }

    if (signal?.aborted) throw new AbortedError('[executeSharedBundlePlans] After shared bundles');
  });
}

// Unlike Promise.all, waits for every bundle before it rethrows, so a failed one cannot leave its
// siblings running into the next rebuild, which re-runs every plan after an incomplete run.
async function allOrFirstFailure<T>(tasks: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(tasks);
  const failed = settled.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  );
  if (failed) throw failed.reason;
  return settled.map(result => (result as PromiseFulfilledResult<T>).value);
}
