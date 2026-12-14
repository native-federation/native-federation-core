import type { FederationInfo, OutputFile } from '../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import { assertSharedCacheKey, getBuildAdapter, setBuildAdapter } from './build/build-adapter.js';
import { buildForFederation } from './build/build-for-federation.js';
import type {
  NFAdapterOptions,
  NormalizedFederationOptions,
} from '../domain/core/federation-options.contract.js';
import { getBareImports } from './build/get-bare-imports.js';
import { normalizeFederationOptions } from './normalize-options.js';
import type {
  MappingImportResolver,
  NFBuildAdapter,
} from '../domain/core/build-adapter.contract.js';
import { rebuildForFederationCore } from './build/rebuild-for-federation.js';
import { collectInputs, collectOutputFiles } from './cache/federation-cache.js';
import type { FederationCache } from '../domain/core/federation-cache.contract.js';
import { mappingImportResolverFor } from '../config/mapping-imports.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import type { NfFileWatcher } from '../domain/utils/file-watcher.contract.js';
import { createdFilesSource } from '../utils/file-watcher.js';

export interface BuildHelperParams {
  options: NFAdapterOptions;
  adapter: NFBuildAdapter;
}

export interface FederationBuilder {
  init(params: BuildHelperParams): Promise<FederationBuilder>;
  /** The first build after every init is a full build; later ones rebuild what changed. */
  build(opts?: {
    /** On a rebuild, the files changed since the last; empty or missing means unknown: rebuild all. */
    modifiedFiles?: string[];
    signal?: AbortSignal;
    /**
     * Core's watcher (`createNfWatcher`), one per builder, so a rebuild can tell an edited file
     * from a created one. Another watcher is ignored.
     */
    watcher?: NfFileWatcher;
  }): Promise<void>;
  close(): Promise<void>;
  /**
   * For a bundle core does not build: take a new one at the start of each of its runs, since a
   * resolver answers from the files as it first read them. Undefined when nothing is mapped.
   */
  createMappingImportResolver(): MappingImportResolver | undefined;
  readonly federationInfo: FederationInfo;
  readonly outputFiles: OutputFile[] | undefined;
  /** What the mapping and exposed bundles' latest builds read: feed it to the watcher. */
  readonly inputs: string[];
  readonly adapterData: Record<string, unknown> | undefined;
  readonly bareImports: string[];
  readonly config: NormalizedFederationConfig;
  readonly options: NormalizedFederationOptions;
}

let bareImports: string[] = [];
let config: NormalizedFederationConfig;
let options: NormalizedFederationOptions;
let fedInfo: FederationInfo;
let builtCache: FederationCache | undefined;

async function init(params: BuildHelperParams): Promise<FederationBuilder> {
  assertSharedCacheKey(params.adapter);
  // Registered only once normalize succeeds, so a failed init keeps the previous adapter and config.
  const normalized = await normalizeFederationOptions(params.options, params.adapter);
  setBuildAdapter(params.adapter);

  options = normalized.options;
  config = normalized.config;

  bareImports = getBareImports(config);
  return federationBuilder;
}

const build: FederationBuilder['build'] = async (opts = {}) => {
  const created = opts.watcher && createdFilesSource(opts.watcher)?.snapshotCreated();
  const full = builtCache !== options.federationCache;
  if (full) {
    const cache = options.federationCache;
    fedInfo = await buildForFederation(config, options, bareImports, opts.signal);
    builtCache = cache;
  } else {
    fedInfo = await rebuildForFederationCore(
      config,
      options,
      bareImports,
      opts.modifiedFiles ?? [],
      {
        signal: opts.signal,
        isNew: created?.isNew,
      }
    );
  }
  // A create still in the watcher's debounce window is not in this run's modifiedFiles: keep it. A
  // run that builds all, as an empty modifiedFiles does, consumes the creates the watcher had
  // delivered when it started.
  const all = full || !opts.modifiedFiles?.length;
  created?.consume(all ? undefined : opts.modifiedFiles);
};

async function close(): Promise<void> {
  return getBuildAdapter().dispose();
}

function createMappingImportResolver(): MappingImportResolver | undefined {
  if (!config) throw new Error('Call federationBuilder.init before createMappingImportResolver.');
  return mappingImportResolverFor(config.sharedMappings, nodeIo, options.federationCache);
}

export const federationBuilder: FederationBuilder = {
  init,
  build,
  close,
  createMappingImportResolver,
  get federationInfo() {
    return fedInfo;
  },
  get outputFiles(): OutputFile[] | undefined {
    return options && collectOutputFiles(options.federationCache);
  },
  get inputs(): string[] {
    return options ? collectInputs(options.federationCache) : [];
  },
  get adapterData(): Record<string, unknown> | undefined {
    return options?.federationCache.adapterData;
  },
  get bareImports(): string[] {
    return bareImports;
  },
  get config(): NormalizedFederationConfig {
    return config;
  },
  get options(): NormalizedFederationOptions {
    return options;
  },
};
