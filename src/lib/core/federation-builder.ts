import type { FederationInfo, OutputFile } from '../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import { getBuildAdapter, setBuildAdapter } from './build/build-adapter.js';
import { buildForFederation } from './build/build-for-federation.js';
import {
  type FederationOptions,
  type NormalizedFederationOptions,
} from '../domain/core/federation-options.contract.js';
import { getExternals } from './build/get-externals.js';
import { normalizeFederationOptions } from './normalize-options.js';
import type { NFBuildAdapter } from '../domain/core/build-adapter.contract.js';
import { rebuildForFederation } from './build/rebuild-for-federation.js';
import { collectOutputFiles } from './cache/federation-cache.js';
import type { FederationCache } from '../domain/core/federation-cache.contract.js';

export interface BuildHelperParams {
  options: FederationOptions;
  adapter: NFBuildAdapter;
}

/** What `federationBuilder.init` resolves to. One per process: a later `init` re-points it. */
export interface FederationBuilder {
  /** Builds in full the first time after `init`; later builds rebuild what changed. */
  build(opts?: { modifiedFiles?: string[]; signal?: AbortSignal }): Promise<void>;
  /** Disposes the adapter. */
  close(): Promise<void>;
  /** Set once a build succeeds. */
  readonly federationInfo: FederationInfo;
  readonly outputFiles: OutputFile[] | undefined;
  readonly adapterData: Record<string, unknown> | undefined;
  readonly externals: string[];
  readonly config: NormalizedFederationConfig;
  readonly options: NormalizedFederationOptions;
}

let externals: string[] = [];
let config: NormalizedFederationConfig;
let options: NormalizedFederationOptions;
let fedInfo: FederationInfo;
let builtCache: FederationCache | undefined;

async function init(params: BuildHelperParams): Promise<FederationBuilder> {
  const normalized = await normalizeFederationOptions(params.options, undefined, {
    externals: params.adapter.externals,
  });

  setBuildAdapter(params.adapter);

  options = normalized.options;
  config = normalized.config;

  externals = getExternals(config);

  return federationBuilder;
}

async function build(opts: { modifiedFiles?: string[]; signal?: AbortSignal } = {}): Promise<void> {
  if (builtCache !== options.federationCache) {
    const cache = options.federationCache;
    fedInfo = await buildForFederation(config, options, externals, opts.signal);
    builtCache = cache;
  } else {
    fedInfo = await rebuildForFederation(
      config,
      options,
      externals,
      opts.modifiedFiles ?? [],
      opts.signal
    );
  }
}

async function close(): Promise<void> {
  return getBuildAdapter().dispose();
}

export const federationBuilder = {
  /** Loads and normalizes the config, and resolves to the builder. */
  init,
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  build,
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  close,
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  get federationInfo() {
    return fedInfo;
  },
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  get outputFiles(): OutputFile[] | undefined {
    return options && collectOutputFiles(options.federationCache);
  },
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  get adapterData(): Record<string, unknown> | undefined {
    return options?.federationCache.adapterData;
  },
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  get externals(): string[] {
    return externals;
  },
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  get config(): NormalizedFederationConfig {
    return config;
  },
  /** @deprecated Use the builder `federationBuilder.init()` resolves to. */
  get options(): NormalizedFederationOptions {
    return options;
  },
};
