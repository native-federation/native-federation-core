import type { ImportToPath } from '../utils/mapped-path.contract.js';
import type {
  AutoRequiredOptions,
  DependencyConfig,
  NormalizedSharedDependenciesConfig,
  SharedDependenciesConfig,
} from './dependency-config.contract.js';
import type { ConfigBuilder, WorkspaceMappingsBuilder } from './config-builders.contract.js';
import type { ChunkNames } from '../core/chunk.js';

export type ExposeEntry = { file: string; element?: string };

// Mappings still take the 4.x `includeSecondaries`.
export type MappingConfigInput = Omit<
  DependencyConfig,
  'build' | 'platform' | 'packageJson' | 'secondaries'
> & {
  build?: 'separate' | 'package';
  includeSecondaries?:
    boolean | { skip?: string | string[]; resolveGlob?: boolean; keepAll?: boolean };
};

// Declares a package by prefix, see `mappingsFromWorkspace().package()`. It selects nothing.
export type SharedMappingPackageEntry = Omit<MappingConfigInput, 'build'> & { package: string };

export type SharedMappingEntry =
  string | [string[], MappingConfigInput] | SharedMappingPackageEntry;

/** Selection pattern -> config, kept in declaration order: first match wins. */
export type SharedMappingConfigs = Record<string, MappingConfigInput>;

/** The declared `sharedMappings` patterns, in order; `null` selects every alias, `[]` none. */
export interface SharedMappingSelection {
  patterns: readonly string[] | null;
}

/**
 * Only the subset of `DependencyConfig` a mapping can act on — `build` picks a bundle of its own,
 * `chunks` applies to the bundle the mapping is built in (absent: the global `chunks`), and
 * `platform`/`packageInfo`/`packageJson` have nothing to select. `version` stays optional until
 * normalize resolves each package's; `requiredVersion` keeps its `AutoRequiredOptions` for the
 * record to apply to that version.
 *
 * `includeSecondaries` collapses to a boolean meaning "exempt from `ignoreUnusedDeps` pruning".
 * `resolveGlob` is lifted out of it because a mapping has no secondaries to apply it to.
 */
export interface NormalizedMappingConfig {
  singleton: boolean;
  strictVersion: boolean;
  build?: 'separate' | 'package';
  chunks?: boolean;
  requiredVersion?: string | AutoRequiredOptions;
  version?: string;
  shareScope?: string;
  pool?: string;
  preload?: true;
  includeSecondaries?: boolean;
  resolveGlob?: boolean;
}

export type NormalizedSharedMappingConfigs = Record<string, NormalizedMappingConfig>;

// A prefix covers itself and its subpaths, and its config outranks every sharedMappingsConfig pattern.
type NormalizedSharedMappingPackages = Record<string, NormalizedMappingConfig>;

// One config per package; see docs/architecture/mapping-packages.md.
export interface ResolvedMappingPackage extends NormalizedMappingConfig {
  // The explicit one, else the first package.json version from the source entry up to the root.
  version: string;
  // Specifier -> the alias target, or one file of a wildcard's expansion.
  entryPoints: Record<string, string>;
  // Set by a `.package()`; read only by the rewrite tie-break (mapping-imports.md), never published.
  declared?: true;
}

// Package name (the longest declared `.package()` prefix, else the specifier) -> package, in the
// order of each package's first entry.
export type ResolvedMappingPackages = Record<string, ResolvedMappingPackage>;

export interface FederationConfig {
  name?: string;
  exposes?: Record<string, string | ExposeEntry>;
  shared?: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig>;
  platform?: 'browser' | 'node';
  sharedMappings?: Array<SharedMappingEntry> | Pick<WorkspaceMappingsBuilder, 'get'>;
  chunks?: boolean;
  // How core names chunks: `importPrefix` is the bare name they are imported under, `filePrefix`
  // what their file names start with.
  chunkNames?: Partial<ChunkNames>;
  externals?: string[];
  shareScope?: string;
  features?: {
    ignoreUnusedDeps?: boolean;
    integrityHashes?: boolean;
    strictImports?: boolean;
  };
}

export interface NormalizedFederationConfig {
  name: string;
  exposes: Record<string, ExposeEntry>;
  shared: NormalizedSharedDependenciesConfig;
  sharedMappings: ResolvedMappingPackages;
  chunks: boolean;
  // Defaulted by withNativeFederation, checked by normalize.
  chunkNames: ChunkNames;
  externals: string[];
  shareScope?: string;
  platform?: 'browser' | 'node';
  features: {
    ignoreUnusedDeps: boolean;
    integrityHashes: boolean;
    strictImports: boolean;
  };
}

/** What `withNativeFederation` returns; normalize resolves `shared` and the `sharedMappings` selection. */
export interface DeclaredFederationConfig extends Omit<
  NormalizedFederationConfig,
  'shared' | 'sharedMappings'
> {
  /** The format `withNativeFederation` wrote; normalize reads only its own. */
  $version: string;
  // A builder until normalize calls its get().
  shared?: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig>;
  sharedMappings: SharedMappingSelection;
  sharedMappingsConfig: NormalizedSharedMappingConfigs;
  sharedMappingPackages?: NormalizedSharedMappingPackages;
}

// The config while normalize selects, prunes and expands the mappings, before it resolves them.
export type UnresolvedFederationConfig = Omit<
  DeclaredFederationConfig,
  '$version' | 'shared' | 'sharedMappings'
> & {
  shared: NormalizedSharedDependenciesConfig;
  sharedMappings: ImportToPath;
};
