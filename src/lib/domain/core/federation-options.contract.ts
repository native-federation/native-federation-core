import type { NFBuildAdapter } from './build-adapter.contract.js';
import type { FederationCache } from './federation-cache.contract.js';
import type { AnalyzerOptions, ModuleAnalyzer } from './analyzer.contract.js';

/** An adapter's own options type holds one of these; it never extends it. */
export interface NFAdapterOptions {
  /** Every relative path in these options and in the config resolves against it. */
  workspaceRoot: string;
  outputPath: string;
  federationConfig: string;
  /**
   * Files the adapter builds with core's `bareImports` besides the exposed modules; each starts
   * the walk.
   */
  entryPoints?: string[];
  /** Default: `false`. */
  dev?: boolean;
  /**
   * Core keeps its files under `<cacheRoot>/<name>`. Default:
   * `node_modules/.cache/native-federation`.
   */
  cacheRoot?: string;
  /** Pass it only while build notifications are on; core publishes it on dev builds. */
  buildNotificationsEndpoint?: string;
  /**
   * Called at most once per `init`, only when the config uses `fromTsConfig` or shares something.
   * Pass `typescriptAnalyzer({ tsConfig })` from `@softarc/native-federation-typescript-analyzer`,
   * with the tsconfig the build compiles with; the shape of an analyzer may change in a minor.
   * Each call returns a new analyzer: closing a builder disposes the one it got.
   */
  analyzer?: (options: AnalyzerOptions) => Promise<ModuleAnalyzer>;
}

/** @deprecated Renamed to `NFAdapterOptions`. */
export type FederationOptions = NFAdapterOptions;

export interface NormalizedFederationOptions extends Omit<
  NFAdapterOptions,
  'cacheRoot' | 'analyzer'
> {
  entryPoints: string[];
}

export interface BuildContext extends NormalizedFederationOptions {
  federationCache: FederationCache;
  adapter: NFBuildAdapter;
}
