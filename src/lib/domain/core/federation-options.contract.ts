import type { NFBuildAdapter } from './build-adapter.contract.js';
import type { FederationCache } from './federation-cache.contract.js';
import type { ModuleAnalysis, ModuleNavigator, ProviderOptions } from './providers.contract.js';

/** An adapter's own options type holds one of these; it never extends it. */
export interface NFAdapterOptions {
  /** Every relative path in these options and in the config resolves against it. */
  workspaceRoot: string;
  /** Where the remote's files and remoteEntry.json go. */
  outputPath: string;
  federationConfig: string;
  /** The tsconfig the build compiles with; read against `workspaceRoot`, a missing file throws. */
  tsConfig?: string;
  /**
   * Files the adapter builds with core's `bareImports` besides the exposed modules; each starts
   * the walk.
   */
  entryPoints?: string[];
  /** A development build. Default: `false`. */
  dev?: boolean;
  /**
   * Core keeps its files under `<cacheRoot>/<name>`. Default:
   * `node_modules/.cache/native-federation`.
   */
  cacheRoot?: string;
  /** Pass it only while build notifications are on; core publishes it on dev builds. */
  buildNotificationsEndpoint?: string;
  /**
   * Called at most once per normalize, only when something is shared or mapped: the walk. Pass
   * `typescriptNavigator`; the shape of a navigator may change in a minor.
   */
  navigator?: (options: ProviderOptions) => Promise<ModuleNavigator>;
  /**
   * Called at most once per normalize, only when a shared mapping is published. Pass
   * `typescriptAnalysis`; the shape of an analysis may change in a minor.
   */
  analysis?: (options: ProviderOptions) => Promise<ModuleAnalysis>;
}

/** @deprecated Renamed to `NFAdapterOptions`. */
export type FederationOptions = NFAdapterOptions;

export interface NormalizedFederationOptions extends Omit<
  NFAdapterOptions,
  'cacheRoot' | 'navigator' | 'analysis'
> {
  entryPoints: string[];
}

// Core's own view of a run: not exported from any entry point. The providers' instances live on
// the federationCache.
export interface BuildContext extends NormalizedFederationOptions {
  // Its cachePath is `<cacheRoot>/<name>`.
  federationCache: FederationCache;
  adapter: NFBuildAdapter;
}
