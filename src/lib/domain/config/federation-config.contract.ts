import type { ImportToPath } from '../utils/mapped-path.contract.js';
import type {
  DependencyConfig,
  NormalizedSharedDependenciesConfig,
  SharedDependenciesConfig,
} from './dependency-config.contract.js';
import type { ConfigBuilder } from './config-builders.contract.js';
import type { ChunkNames } from '../core/chunk.js';

export type ExposeEntry = {
  file: string;
  /** Copied to the exposed module's record in remoteEntry.json. */
  element?: string;
};

/** @deprecated A mapping package takes `MappingPackageConfig`. */
export type MappingConfigInput = DependencyConfig;

/** @deprecated `sharedMappings` takes `SharedMappingsConfig`, such as `fromTsConfig('tsconfig.json')`. */
export type SharedMappingEntry = string;

/** A workspace library shared as one package. */
export type MappingPackageConfig = Omit<DependencyConfig, 'packageJson' | 'pool' | 'build'> & {
  /** Each mapping package is built in a bundle of its own. */
  build?: 'package';
  /** The exact version the library provides. Default: its package.json version. */
  version?: string;
  /** Specifier, or a pattern with one '*', -> path from the workspace root with the same '*'. */
  entries: Record<string, string>;
};

export interface SharedMappingsConfig {
  /** A key is a package name, or a pattern with one '*' whose every match is its own package. */
  packages: Record<string, MappingPackageConfig>;
}

// The declared config without `entries` and `secondaries`, so the hashed config holds no absolute path
// but `entryPoints`.
export type NormalizedMappingPackage = Omit<
  MappingPackageConfig,
  | 'entries'
  | 'secondaries'
  | 'build'
  | 'singleton'
  | 'strictVersion'
  | 'version'
  | 'requiredVersion'
> & {
  singleton: boolean;
  strictVersion: boolean;
  // The explicit one, else the first package.json version from the source entry up to the root.
  version: string;
  requiredVersion: string;
  // Specifier -> its file, or the folder a path names.
  entryPoints: Record<string, string>;
};

// Package name -> package, in the order of each package's first entry.
export type NormalizedSharedMappingsConfig = Record<string, NormalizedMappingPackage>;

export interface FederationConfig {
  /** Unique name of this host or remote; also names its build cache folder. */
  name: string;
  /** Exposed name -> file relative to the workspace root. */
  exposes?: Record<string, string | ExposeEntry>;
  shared?: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig>;
  /** The platform the shared packages resolve and build for. Default: `'browser'`. */
  platform?: 'browser' | 'node';
  /** Workspace libraries shared as packages, such as `fromTsConfig('tsconfig.json')`. */
  sharedMappings?: SharedMappingsConfig | ConfigBuilder<SharedMappingsConfig>;
  chunkNames?: Partial<ChunkNames>;
  /** Specifiers left bare and never published; they win over `shared` and `sharedMappings`. */
  externals?: string[];
  /** The share scope of every package that sets none. Default: the global scope. */
  shareScope?: string;
  features?: {
    /** Writes integrity hashes into remoteEntry.json. Default: `false`. */
    integrityHashes?: boolean;
    /** A full build fails on a bare import remoteEntry.json does not declare. Default: `true`. */
    strictImports?: boolean;
    /**
     * Chunks are imported by bare name (the file stem) and listed in the import map, not by
     * relative path. Default: `false`.
     */
    chunksInImportMap?: boolean;
  };
}

export interface NormalizedFederationConfig {
  name: string;
  exposes: Record<string, ExposeEntry>;
  shared: NormalizedSharedDependenciesConfig;
  sharedMappings: NormalizedSharedMappingsConfig;
  // Defaulted by withNativeFederation, checked by normalize.
  chunkNames: ChunkNames;
  externals: string[];
  // As declared; packages carry the effective one.
  shareScope?: string;
  platform: 'browser' | 'node';
  features: {
    integrityHashes: boolean;
    strictImports: boolean;
    chunksInImportMap: boolean;
  };
}

/** What `withNativeFederation` returns; normalize resolves `shared` and `sharedMappings`. */
export interface DeclaredFederationConfig extends Omit<
  NormalizedFederationConfig,
  'shared' | 'sharedMappings'
> {
  /** The format `withNativeFederation` wrote; normalize reads only its own. */
  $version: string;
  // Builders until normalize calls their get().
  shared?: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig>;
  sharedMappings?: SharedMappingsConfig | ConfigBuilder<SharedMappingsConfig>;
}

// The config while normalize selects, prunes and expands the mappings, before it resolves them.
export type UnresolvedFederationConfig = Omit<
  DeclaredFederationConfig,
  '$version' | 'shared' | 'sharedMappings'
> & {
  shared: NormalizedSharedDependenciesConfig;
  // Specifier or pattern -> its absolute path; the declared packages say which package owns it.
  sharedMappings: ImportToPath;
  mappingPackages: SharedMappingsConfig['packages'];
};
