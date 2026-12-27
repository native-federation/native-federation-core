import type { ImportToPath } from '../utils/mapped-path.contract.js';
import type {
  DependencyConfig,
  NormalizedSharedDependenciesConfig,
  SharedDependenciesConfig,
} from './dependency-config.contract.js';
import type { ConfigBuilder } from './config-builders.contract.js';
import type { ChunkFilesConfig } from '../core/chunk.js';

export type ExposeConfig = {
  /** Relative to the workspace root. */
  file: string;
  /** Copied to the exposed module's record in remoteEntry.json. */
  element?: string;
};

/** A workspace library shared as one package. */
export type MappingPackageConfig = Omit<DependencyConfig, 'packageJson' | 'build'> & {
  /**
   * `'pool'` builds the mappings of one `pool` label in one bundle. `'all'`, on any mapping, builds
   * every mapping that sets no `build` in one bundle. Default: `'package'`.
   */
  build?: 'package' | 'pool' | 'all';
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
  'entries' | 'secondaries' | 'singleton' | 'strictVersion' | 'version' | 'requiredVersion'
> & {
  singleton: boolean;
  strictVersion: boolean;
  // The explicit one, else the first package.json version from the source entry up to the root.
  version: string;
  requiredVersion: string;
  // What the config sets for both, to settle them again.
  asked?: Pick<MappingPackageConfig, 'version' | 'requiredVersion'>;
  // Specifier -> its file, or the folder a path names.
  entryPoints: Record<string, string>;
};

// Package name -> package, in the order of each package's first entry.
export type NormalizedSharedMappingsConfig = Record<string, NormalizedMappingPackage>;

export interface FederationConfig {
  /** Unique name of this host or remote; also names its build cache folder. */
  name: string;
  /** This app's version, written to remoteEntry.json: a string or `versionFromPackageJson()`. */
  version?: string | ConfigBuilder<string>;
  /** Exposed name -> file relative to the workspace root. */
  exposes?: Record<string, string | ExposeConfig>;
  shared?: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig>;
  /** The platform the shared packages resolve and build for. Default: `'browser'`. */
  platform?: 'browser' | 'node';
  /** Workspace libraries shared as packages, such as `fromTsConfig('tsconfig.json')`. */
  sharedMappings?: SharedMappingsConfig | ConfigBuilder<SharedMappingsConfig>;
  /** How chunk files are named and imported. */
  chunkFiles?: ChunkFilesConfig;
  /** Specifiers left bare and never published; they win over `shared` and `sharedMappings`. */
  externals?: string[];
  /** The share scope of every package that sets none. Default: the global scope. */
  shareScope?: string;
  features?: {
    /** Writes integrity hashes into remoteEntry.json. Default: `false`. */
    integrityHashes?: boolean;
    /**
     * Fails the build on a bare import remoteEntry.json does not declare; after a builder's first
     * success it only warns. Default: `true`.
     */
    strictImports?: boolean;
    /**
     * Adds what each built file imports to remoteEntry.json, for devtools. It shows how the app is
     * built, and `graph` can show a source file's name: a debug option. Default: `false`.
     */
    importGraph?: boolean;
  };
}

export interface NormalizedFederationConfig {
  name: string;
  version?: string;
  // The declared object form; a string entry becomes `{ file }`.
  exposes: Record<string, ExposeConfig>;
  shared: NormalizedSharedDependenciesConfig;
  sharedMappings: NormalizedSharedMappingsConfig;
  // Defaulted by withNativeFederation, checked by normalize.
  chunkFiles: Required<ChunkFilesConfig>;
  externals: string[];
  // As declared; packages carry the effective one.
  shareScope?: string;
  platform: 'browser' | 'node';
  features: {
    integrityHashes: boolean;
    strictImports: boolean;
    importGraph?: boolean;
  };
}

/** What `withNativeFederation` returns; normalize resolves the builders in it. */
export interface DeclaredFederationConfig extends Omit<
  NormalizedFederationConfig,
  'version' | 'shared' | 'sharedMappings'
> {
  // A field a 5.x minor adds is optional here, so an older 5.x core's declared config normalizes.
  /** The format `withNativeFederation` wrote; normalize reads only its own. */
  $version: string;
  // Builders until normalize calls their get().
  version?: string | ConfigBuilder<string>;
  shared?: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig>;
  sharedMappings?: SharedMappingsConfig | ConfigBuilder<SharedMappingsConfig>;
}

// The config while normalize selects, prunes and expands the mappings, before it resolves them.
export type UnresolvedFederationConfig = Omit<
  DeclaredFederationConfig,
  '$version' | 'version' | 'shared' | 'sharedMappings'
> & {
  version?: string;
  shared: NormalizedSharedDependenciesConfig;
  // Specifier or pattern -> its absolute path; the declared packages say which package owns it.
  sharedMappings: ImportToPath;
  mappingPackages: SharedMappingsConfig['packages'];
};
