import type {
  ExposesInfo,
  FileImports,
  IntegrityMap,
  OutputFile,
} from './federation-info.contract.js';
import type { Versions } from '../config/dependency-config.contract.js';
import type { MappingImportResolver } from './build-adapter.contract.js';
import type { ModuleAnalysis, ModuleNavigator } from './providers.contract.js';

// Core resets it at the start of every run: a bundler context outlives the run, so its session
// would go stale.
export type ResettableMappingResolver = MappingImportResolver & {
  reset(): void;
  // The resolver's answer, or undefined for an import that crosses into no other mapping; quiet
  // when core re-asks, so only a bundler's own calls warn.
  decide(importedFile: string, importerFile: string, quiet?: boolean): string | null | undefined;
  // Changes when a mapping's specifier or resolved entry file does.
  tableKey(): string;
};

// Why the walk reached an entry point of a shared package that is not published, and the first
// file or package folder that imports it.
export interface Unpublished {
  reason: 'excluded' | 'unexported' | 'unresolved';
  importer: string;
}

// A mapping or exposed bundle's last successful build, written once its files took their final
// names, so the inputs and the files always come from the same run.
export interface BuiltBundle {
  inputs: string[];
  // The inputs with symlinks resolved and case folded, the spelling selection compares; sorted.
  canonicalInputs: string[];
  files: OutputFile[];
  // A chunk's written base name -> the one the adapter reported.
  builtAs?: Record<string, string>;
  decisions: Decisions;
  // Importers with decisions before this build that it no longer reads; its next build is told.
  left?: string[];
  // The exposed bundle's records.
  exposes?: ExposesInfo[];
}

// What a build produces, before core records its decisions.
export type BundleRecord = Omit<BuiltBundle, 'decisions' | 'left'>;

// Importer -> imported file -> the resolver's answer to an import that crossed into another
// mapping. See docs/architecture/file-watcher.md.
export type Decisions = Record<string, Record<string, string | null>>;

// Package name -> specifier -> the entry file a bundle wrote for it.
export type PackageFiles = Record<string, Record<string, string>>;

// Core's build state across the runs of one init; core creates it in normalize.
export type FederationCache = {
  // Each shared package's entry files; records are made from the config at assembly.
  sharedEntryFiles?: PackageFiles;
  // What each package provided and accepts when the shared bundles last ran.
  sharedVersions?: Record<string, Versions>;
  // Each mapping package's entry files, merged per mapping bundle.
  mappingEntryFiles?: PackageFiles;
  integrity?: IntegrityMap;
  // Keyed by bundle name, so re-running a bundle replaces its files instead of adding them again.
  sharedFiles?: Record<string, OutputFile[]>;
  // What the adapter's cacheData returned per shared bundle, from the build or its cache entry.
  adapterData?: Record<string, unknown>;
  // Keyed by mapping or exposed bundle name; a full build starts it without decisions.
  builtBundles?: Record<string, BuiltBundle>;
  // Keyed like builtBundles: the entry files the adapter's context was set up with.
  entryFiles?: Record<string, string | undefined>;
  // Keyed like builtBundles: every file changed since that bundle's last successful build.
  pendingFiles?: Record<string, string[]>;
  // The pending files core added that no run reported (a flip, or an answer it no longer holds), by
  // bundle, canonically spelled; cleared when it builds.
  flippedOnly?: Record<string, string[]>;
  // Bundles a rebuild set out to build that have not built successfully since.
  unfinished?: string[];
  // Every importer each bundle's build in flight asked the resolver about, with its answers; kept
  // when it fails, until that bundle's next build.
  stagedDecisions?: Record<string, Decisions>;
  // When the latest run that built all it selected started.
  runStartedAt?: number;
  // Every file a build read or a run was told of, canonically spelled: false while its next report
  // is a create, as it was deleted, or appeared too late for a run to be told of it.
  knownFiles?: Map<string, boolean>;
  // The bundler's file names the latest run's renames removed from the outdir, and the run's before
  // it: a watcher reports their deletes on a later run, up to a run late, and they are core's own.
  renamedAway?: string[];
  renamedAwayBefore?: string[];
  // The resolver's table key at the last selection.
  mappingTableKey?: string;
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
    { mtimeMs: number; ctimeMs?: number; size: number; imports: FileImports }
  >;
  // `<cacheRoot>/<name>`: core owns this folder and may empty it.
  cachePath: string;
};
