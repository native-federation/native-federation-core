import type {
  ChunkInfo,
  IntegrityMap,
  OutputFile,
  SharedInfo,
} from './federation-info.contract.js';

export type FederationCache<TBundlerCache = unknown> = {
  externals: SharedInfo[];
  chunks?: ChunkInfo;
  integrity?: IntegrityMap;
  // Keyed by bundle name, so re-running a bundle replaces its files instead of adding them again.
  externalFiles?: Record<string, OutputFile[]>;
  // What the adapter's cacheData returned per shared bundle, from the build or its cache entry.
  adapterData?: Record<string, unknown>;
  // Replaced on every build, never merged.
  artifactFiles?: OutputFile[];
  // Core-owned: set while a shared bundle run is in flight, and left set when it fails.
  sharedRunIncomplete?: boolean;
  // Core-owned: the bare imports of each published script by absolute path, with the stat stamp
  // they were read at. Replaced on every build.
  bareImports?: Record<
    string,
    { mtimeMs: number; ctimeMs?: number; size: number; specifiers: string[] }
  >;
  bundlerCache: TBundlerCache;
  cachePath: string;
};
