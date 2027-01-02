import type { FederationInfo, OutputFile } from '../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import { assertSharedCacheKey } from './build/build-adapter.js';
import { buildForFederation } from './build/build-for-federation.js';
import type {
  BuildContext,
  NFAdapterOptions,
  NormalizedFederationOptions,
} from '../domain/core/federation-options.contract.js';
import { getBareImports } from './build/get-bare-imports.js';
import { normalizeFederationOptions } from './normalize-options.js';
import type {
  MappingImportResolver,
  NFBuildAdapter,
} from '../domain/core/build-adapter.contract.js';
import type { ModuleAnalyzer } from '../domain/core/analyzer.contract.js';
import { rebuildForFederation } from './build/rebuild-for-federation.js';
import { collectInputs, collectOutputFiles } from './cache/federation-cache.js';
import { mappingImportResolverFor } from '../config/mapping-imports.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import type { NfFileWatcher } from '../domain/utils/file-watcher.contract.js';
import { createdFilesSource } from '../utils/file-watcher.js';

export interface BuildHelperParams {
  options: NFAdapterOptions;
  adapter: NFBuildAdapter;
}

/**
 * What `federationBuilder.init` returns. Give each `init` its own adapter instance. Builds of two
 * builders may overlap when each also has its own watcher, cache folder (`<cacheRoot>/<name>`) and
 * `outputPath`; builds of one builder may not.
 */
export interface FederationBuilder {
  /** Builds in full until one succeeds; later builds given `modifiedFiles` rebuild what changed. */
  build(opts?: {
    /**
     * The files changed since the last build; empty means none did. Leave it out when you don't
     * know: core then builds in full.
     */
    modifiedFiles?: string[];
    /**
     * Aborting rejects the build: with `AbortedError` (`./internal`), or with what the adapter's
     * `build` threw.
     */
    signal?: AbortSignal;
    /**
     * Core's watcher (`createNfWatcher`), one per builder, so a rebuild can tell an edited file
     * from a created one. Another watcher is ignored.
     */
    watcher?: NfFileWatcher;
  }): Promise<void>;
  /**
   * Releases everything `init` opened, the adapter included. Call it after a one-off build too, once
   * the last build has settled.
   */
  close(): Promise<void>;
  /**
   * For a bundle core does not build: take a new one at the start of each of its runs, since a
   * resolver answers from the files as it first read them. Do not use one after `close()`.
   * Undefined when nothing is mapped.
   */
  createMappingImportResolver(): MappingImportResolver | undefined;
  /** Set once a build succeeds. */
  readonly federationInfo: FederationInfo;
  /** Empty before the first build. */
  readonly outputFiles: readonly OutputFile[];
  /** What the mapping and exposed bundles' latest builds read: feed it to the watcher. */
  readonly inputs: readonly string[];
  readonly adapterData: Readonly<Record<string, unknown>> | undefined;
  readonly bareImports: readonly string[];
  /** Its shape may change in a minor; the type is on `./internal`. */
  readonly config: NormalizedFederationConfig;
  /** Its shape may change in a minor; name its type `FederationBuilder['options']`. */
  readonly options: NormalizedFederationOptions;
}

async function init(params: BuildHelperParams): Promise<FederationBuilder> {
  assertSharedCacheKey(params.adapter);
  const { analyzer: open } = params.options;
  let analyzer: ModuleAnalyzer | undefined;
  const disposeAnalyzer = async () => analyzer?.dispose?.();
  // The first error is the cause, so one from the analyzer's dispose must not replace it.
  const failWith = async (error: unknown): Promise<never> => {
    await disposeAnalyzer().catch(() => undefined);
    throw error;
  };
  const { config, options, federationCache } = await normalizeFederationOptions(
    { ...params.options, analyzer: open && (async given => (analyzer = await open(given))) },
    params.adapter
  ).catch(failWith);
  const context: BuildContext = { ...options, federationCache, adapter: params.adapter };
  const bareImports = getBareImports(config);
  let fedInfo!: FederationInfo;
  let built = false;

  return {
    async build(opts = {}) {
      const created = opts.watcher && createdFilesSource(opts.watcher)?.snapshotCreated();
      const modifiedFiles = built ? opts.modifiedFiles : undefined;
      if (modifiedFiles) {
        fedInfo = await rebuildForFederation(config, context, bareImports, modifiedFiles, {
          signal: opts.signal,
          isNew: created?.isNew,
        });
      } else {
        built = false;
        fedInfo = await buildForFederation(config, context, bareImports, opts.signal, !fedInfo);
        built = true;
      }
      created?.consume(opts.modifiedFiles ?? [], !modifiedFiles);
    },
    async close() {
      try {
        await params.adapter.dispose();
      } catch (error) {
        return failWith(error);
      }
      await disposeAnalyzer();
    },
    createMappingImportResolver() {
      return mappingImportResolverFor(config.sharedMappings, nodeIo, federationCache, {
        isAppBuild: true,
      });
    },
    get federationInfo() {
      return fedInfo;
    },
    get outputFiles() {
      return collectOutputFiles(federationCache);
    },
    get inputs() {
      return collectInputs(federationCache);
    },
    get adapterData() {
      return federationCache.adapterData;
    },
    bareImports,
    config,
    options,
  };
}

export const federationBuilder = {
  /** Checks the adapter, loads and normalizes the config, and resolves to a new builder. */
  init,
};
