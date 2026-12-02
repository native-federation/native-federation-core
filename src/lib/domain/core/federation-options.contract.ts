import type { FederationCache } from './federation-cache.contract.js';

// An adapter's own options type holds one of these; it never extends it.
export interface NFAdapterOptions {
  workspaceRoot: string;
  outputPath: string;
  federationConfig: string;
  /**
   * The tsconfig the build compiles with; shared mappings read its `paths`. Resolved against
   * `workspaceRoot` and normalized to an absolute path; a missing file throws.
   */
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
}

/** @deprecated Renamed to `NFAdapterOptions`. */
export type FederationOptions = NFAdapterOptions;

export interface NormalizedFederationOptions extends Omit<NFAdapterOptions, 'cacheRoot'> {
  // Its cachePath is `<cacheRoot>/<name>`.
  federationCache: FederationCache;
  entryPoints: string[];
}
