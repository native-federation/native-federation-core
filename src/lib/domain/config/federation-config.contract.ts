import type { ImportToPath } from '../utils/mapped-path.contract.js';
import type {
  DependencyConfig,
  NormalizedSharedDependenciesConfig,
  SharedDependenciesConfig,
} from './dependency-config.contract.js';
import type { ConfigBuilder } from './config-builders.contract.js';
import type { ChunkNames } from '../core/chunk.js';

export type ExposeEntry = { file: string; element?: string };

/** @deprecated A mapping package takes `MappingPackageConfig`. */
export type MappingConfigInput = DependencyConfig;

/** @deprecated `sharedMappings` takes `SharedMappingsConfig`, such as `fromTsConfig('tsconfig.json')`. */
export type SharedMappingEntry = string;

// `entries` maps a specifier, or a pattern with one '*', to a path relative to the workspace root
// with the same '*'; see docs/architecture/mapping-packages.md.
export type MappingPackageConfig = Omit<
  DependencyConfig,
  'platform' | 'packageJson' | 'pool' | 'build'
> & {
  /** Default 'package', the only value: each mapping package is built in a bundle of its own. */
  build?: 'package';
  // Exact: what the library provides, instead of its package.json version.
  version?: string;
  entries: Record<string, string>;
};

// A key is a package name, or a pattern with one '*' whose every match is a package of its own.
export interface SharedMappingsConfig {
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
  name?: string;
  exposes?: Record<string, string | ExposeEntry>;
  shared?: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig>;
  /** The platform the shared packages resolve and build for. Default 'browser'. */
  platform?: 'browser' | 'node';
  sharedMappings?: SharedMappingsConfig | ConfigBuilder<SharedMappingsConfig>;
  chunks?: boolean;
  // How core names chunks: `importPrefix` is the bare name they are imported under, `filePrefix`
  // what their file names start with.
  chunkNames?: Partial<ChunkNames>;
  externals?: string[];
  shareScope?: string;
  features?: {
    integrityHashes?: boolean;
    strictImports?: boolean;
  };
}

export interface NormalizedFederationConfig {
  name: string;
  exposes: Record<string, ExposeEntry>;
  shared: NormalizedSharedDependenciesConfig;
  sharedMappings: NormalizedSharedMappingsConfig;
  chunks: boolean;
  // Defaulted by withNativeFederation, checked by normalize.
  chunkNames: ChunkNames;
  externals: string[];
  // As declared; packages carry the effective one.
  shareScope?: string;
  platform: 'browser' | 'node';
  features: {
    integrityHashes: boolean;
    strictImports: boolean;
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
