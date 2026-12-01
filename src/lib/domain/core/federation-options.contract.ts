import type { FederationCache } from './federation-cache.contract.js';

export interface FederationOptions {
  workspaceRoot: string;
  outputPath: string;
  federationConfig: string;
  projectName?: string;
  tsConfig?: string;
  dev?: boolean;
  packageJson?: string;
  entryPoints?: string[];
  /** Pass it only while build notifications are on; core publishes it on dev builds. */
  buildNotificationsEndpoint?: string;
}

export interface NormalizedFederationOptions<TBundlerCache = unknown> extends FederationOptions {
  federationCache: FederationCache<TBundlerCache>;
  entryPoints: string[];
  projectName: string;
}
