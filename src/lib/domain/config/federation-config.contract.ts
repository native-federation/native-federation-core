import type { PreparedSkipList, SkipList } from './skip-list.contract.js';
import type { ImportToPath, PathToImport } from '../utils/mapped-path.contract.js';
import type {
  AutoRequiredOptions,
  ExternalConfigInput,
  NormalizedSharedExternalsConfig,
  SharedExternalsConfig,
} from './external-config.contract.js';
import type { ConfigBuilder } from './config-builders.contract.js';
import type { ChunkNames } from '../core/chunk.js';

export type ExposeEntry = { file: string; element?: string };

export type MappingConfigInput = Omit<
  ExternalConfigInput,
  'build' | 'platform' | 'packageInfo'
> & {
  build?: 'separate' | 'package';
};

// Declares a package by prefix, see `mappingsFromWorkspace().package()`. It selects nothing.
export type SharedMappingPackageEntry = Omit<MappingConfigInput, 'build'> & { package: string };

export type SharedMappingEntry =
  | string
  | [string[], MappingConfigInput]
  | SharedMappingPackageEntry;

/** Selection pattern -> config, kept in declaration order: first match wins. */
export type SharedMappingConfigs = Record<string, MappingConfigInput>;

/** The declared `sharedMappings` patterns, in order; `null` selects every alias, `[]` none. */
export interface SharedMappingSelection {
  patterns: readonly string[] | null;
}

/**
 * Only the subset of `ExternalConfig` a mapping can act on — `build` picks a bundle of its own,
 * `chunks` applies to the bundle the mapping is built in (absent: the global `chunks`), and
 * `platform`/`packageInfo` have nothing to select. `requiredVersion` and `version` stay optional
 * because their defaults are read from the mapped lib's package.json at build time, which is also
 * why an `AutoRequiredOptions` reaches this far unresolved.
 *
 * `includeSecondaries` collapses to a boolean meaning "exempt from `ignoreUnusedDeps`
 * pruning" — stronger than on a shared external, where it only exempts the secondaries.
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
  includeSecondaries?: boolean;
  resolveGlob?: boolean;
}

export type NormalizedSharedMappingConfigs = Record<string, NormalizedMappingConfig>;

// A prefix covers itself and its subpaths, and its config outranks every sharedMappingsConfig pattern.
type NormalizedSharedMappingPackages = Record<string, NormalizedMappingConfig>;

interface ResolvedMappingEntry {
  // The alias target, or one file of a wildcard's expansion.
  entryPoint: string;
  // The longest declared `.package()` prefix, else the specifier.
  package: string;
  config: NormalizedMappingConfig;
}

// Specifier -> entry, in the order normalize produced them.
export type ResolvedMappingEntries = Record<string, ResolvedMappingEntry>;

export interface FederationConfig {
  name?: string;
  exposes?: Record<string, string | ExposeEntry>;
  shared?: SharedExternalsConfig | ConfigBuilder<SharedExternalsConfig>;
  platform?: 'browser' | 'node';
  sharedMappings?: Array<SharedMappingEntry> | ConfigBuilder<Array<SharedMappingEntry>>;
  chunks?: boolean;
  // How core names chunks: `importPrefix` is the bare name they are imported under, `filePrefix`
  // what their file names start with.
  chunkNames?: Partial<ChunkNames>;
  skip?: SkipList;
  externals?: string[];
  shareScope?: string;
  features?: {
    mappingVersion?: boolean;
    ignoreUnusedDeps?: boolean;
    integrityHashes?: boolean;
    strictImports?: boolean;
  };
}

export interface NormalizedFederationConfig {
  name: string;
  exposes: Record<string, ExposeEntry>;
  shared: NormalizedSharedExternalsConfig;
  /** In v5 each entry also carries its resolved package and config, replacing the two fields below. */
  sharedMappings: PathToImport;
  /** Removed in v5: read the config from the `sharedMappings` entry. */
  sharedMappingsConfig: NormalizedSharedMappingConfigs;
  /** Removed in v5: read the package from the `sharedMappings` entry. */
  sharedMappingPackages?: NormalizedSharedMappingPackages;
  skip: PreparedSkipList;
  chunks: boolean;
  // Defaulted by withNativeFederation, checked by normalize.
  chunkNames: ChunkNames;
  externals: string[];
  shareScope?: string;
  platform?: 'browser' | 'node';
  features: {
    mappingVersion: boolean;
    ignoreUnusedDeps: boolean;
    // Always true: remoteEntry.json is dense only. Kept for readers of the normalized config.
    denseChunking: boolean;
    denseExternals: boolean;
    integrityHashes: boolean;
    strictImports: boolean;
  };
}

// The normalized config while normalize selects, prunes and expands the mappings.
export type UnresolvedFederationConfig = Omit<NormalizedFederationConfig, 'sharedMappings'> & {
  sharedMappings: ImportToPath;
};

/** What `withNativeFederation` returns; normalize resolves its `sharedMappings` selection. */
export interface DeclaredFederationConfig
  extends Omit<NormalizedFederationConfig, 'sharedMappings'> {
  /** The format `withNativeFederation` wrote; normalize reads only its own. */
  $version: string;
  sharedMappings: SharedMappingSelection;
}
