import type { FederationCache } from './federation-cache.contract.js';
import type { ModuleAnalysis, ModuleNavigator, ProviderContext } from './providers.contract.js';

/** An adapter's own options type holds one of these; it never extends it. */
export interface NFAdapterOptions {
  /** Every relative path in these options and in the config resolves against it. */
  workspaceRoot: string;
  /** Where the remote's files and remoteEntry.json go. */
  outputPath: string;
  /** The federation.config.mjs file. */
  federationConfig: string;
  /** The tsconfig the build compiles with; read against `workspaceRoot`, a missing file throws. */
  tsConfig?: string;
  /**
   * Files the adapter builds with core's `bareImports` besides the exposed modules; each starts
   * the walk.
   */
  entryPoints?: string[];
  /** Entries keep unhashed names and remoteEntry.json carries dev info. Default: `false`. */
  dev?: boolean;
  /**
   * Core keeps its files under `<cacheRoot>/<name>`. Default:
   * `node_modules/.cache/native-federation`.
   */
  cacheRoot?: string;
  /** Pass it only while build notifications are on; core publishes it on dev builds. */
  buildNotificationsEndpoint?: string;
  /**
   * Called at most once per normalize, only when needed: when the tsconfig paths are read or
   * unused shared dependencies are pruned.
   */
  navigator?: (ctx: ProviderContext) => Promise<ModuleNavigator>;
  /** Called at most once per normalize, only when a shared mapping is published. */
  analysis?: (ctx: ProviderContext) => Promise<ModuleAnalysis>;
}

/** @deprecated Renamed to `NFAdapterOptions`. */
export type FederationOptions = NFAdapterOptions;

// The providers' instances live on the federationCache.
export interface NormalizedFederationOptions extends Omit<
  NFAdapterOptions,
  'cacheRoot' | 'navigator' | 'analysis'
> {
  // Its cachePath is `<cacheRoot>/<name>`.
  federationCache: FederationCache;
  entryPoints: string[];
}
