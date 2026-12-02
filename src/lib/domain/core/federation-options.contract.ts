import type { FederationCache } from './federation-cache.contract.js';
import type { ModuleAnalysis, ModuleNavigator, ProviderContext } from './providers.contract.js';

// An adapter's own options type holds one of these; it never extends it.
export interface NFAdapterOptions {
  workspaceRoot: string;
  outputPath: string;
  federationConfig: string;
  /** The tsconfig the build compiles with; read against `workspaceRoot`, a missing file throws. */
  tsConfig?: string;
  entryPoints?: string[];
  dev?: boolean;
  // Resolved against workspaceRoot; default `node_modules/.cache/native-federation`. Core keeps
  // its files under `<cacheRoot>/<name>`.
  cacheRoot?: string;
  /** Pass it only while build notifications are on; core publishes it on dev builds. */
  buildNotificationsEndpoint?: string;
  /** @deprecated Pass the folder as `projectPath` to `fromPackageJson`. */
  packageJson?: string;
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
