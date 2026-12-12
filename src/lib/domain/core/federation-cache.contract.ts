import type { IntegrityMap, OutputFile } from './federation-info.contract.js';
import type { MappingImportResolver } from './build-adapter.contract.js';
import type { ModuleAnalysis, ModuleNavigator } from './providers.contract.js';

// Core resets it at the start of every run: a bundler context outlives the run, so its session
// would go stale.
export type ResettableMappingResolver = MappingImportResolver & { reset(): void };

// Why the walk reached an entry point of a shared package that is not published, and the first
// file or package folder that imports it.
export interface Unpublished {
  reason: 'excluded' | 'unexported' | 'unresolved';
  importer: string;
}

// Package name -> specifier -> the entry file a bundle wrote for it.
export type PackageFiles = Record<string, Record<string, string>>;

// Core's build state across the runs of one init; core creates it in normalize.
export type FederationCache = {
  // Each shared package's entry files; records are made from the config at assembly.
  sharedEntryFiles?: PackageFiles;
  // Each mapping package's entry files, merged per mapping bundle.
  mappingEntryFiles?: PackageFiles;
  integrity?: IntegrityMap;
  // Keyed by bundle name, so re-running a bundle replaces its files instead of adding them again.
  sharedFiles?: Record<string, OutputFile[]>;
  // What the adapter's cacheData returned per shared bundle, from the build or its cache entry.
  adapterData?: Record<string, unknown>;
  // Replaced on every build, never merged.
  artifactFiles?: OutputFile[];
  // Keyed by mapping or exposed bundle name: the inputs its latest build reported, replaced on
  // every build of that bundle. A new cache per `init` starts it empty.
  bundleInputs?: Record<string, string[]>;
  // Core-owned: set while a shared bundle run is in flight, and left set when it fails.
  sharedRunIncomplete?: boolean;
  // Core-owned: the resolver mapping and exposed bundles were set up with, reset every run.
  mappingResolver?: ResettableMappingResolver;
  // Core-owned: the adapter's providers, made once per normalize and only when needed.
  navigator?: ModuleNavigator;
  analysis?: ModuleAnalysis;
  // Set by normalize, read by the bare-import check; outside every hash.
  unpublished?: Record<string, Unpublished>;
  // Core-owned: what each published script imports, by absolute path, with the stamp it was read
  // at. Replaced on every build.
  importScans?: Record<
    string,
    { mtimeMs: number; ctimeMs?: number; size: number; bare: string[]; relative: string[] }
  >;
  // `<cacheRoot>/<name>`: core owns this folder and may empty it.
  cachePath: string;
};
