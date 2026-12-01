import type { FederationCache } from './federation-cache.contract.js';

// An adapter's own options type holds one of these; it never extends it.
export interface NFAdapterOptions<TBundlerCache = unknown> {
  workspaceRoot: string;
  outputPath: string;
  federationConfig: string;
  tsConfig?: string;
  entryPoints?: string[];
  dev?: boolean;
  cache?: FederationCache<TBundlerCache>;
  /** Pass it only while build notifications are on; core publishes it on dev builds. */
  buildNotificationsEndpoint?: string;
  /** @deprecated Pass the folder as `projectPath` to `fromPackageJson`. */
  packageJson?: string;
}

/** @deprecated Renamed to `NFAdapterOptions`. */
export type FederationOptions = NFAdapterOptions;

export interface NormalizedFederationOptions<TBundlerCache = unknown> extends Omit<
  NFAdapterOptions<TBundlerCache>,
  'cache'
> {
  // Its cachePath is scoped by the config's `name`.
  federationCache: FederationCache<TBundlerCache>;
  entryPoints: string[];
}
