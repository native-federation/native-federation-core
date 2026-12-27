// see docs/architecture/shared-packages.md
export interface RequiredVersionConfig {
  /** Overrides the installed version: the range derives from it and the record publishes it. */
  version?: string;
  /** Default: `'~'`. */
  range?: 'exact' | '^' | '~';
  /** Zeroes the parts the range lets float (`^17.0.0`). Default: `true`. */
  floor?: boolean;
  /** Taken instead when the version fits it; `fromPackageJson` writes it for `'auto'`. */
  declared?: string;
}

export interface DependencyConfig {
  /** One instance across host and remotes. Default: `true`. */
  singleton?: boolean;
  /** The runtime throws on a version mismatch instead of warning. Default: `true`. */
  strictVersion?: boolean;
  /** The accepted range. Default: `'auto'`: the declared range, else `~` on the installed one. */
  requiredVersion?: string | RequiredVersionConfig;
  /** Which entry points besides the main one are published. */
  secondaries?: SecondariesConfig;
  /** `'pool'` builds the packages of one `pool` label in one bundle. Default: `'package'`. */
  build?: 'package' | 'pool';
  /** The label `build: 'pool'` groups by. */
  pool?: string;
  /** The package's bundle splits shared code into chunks. Default: `true`. */
  chunks?: boolean;
  /** Overrides the top-level `shareScope`. */
  shareScope?: string;
  /** Fetched once the import map is in place, before anything imports it. Default: `false`. */
  preload?: boolean;
  /**
   * The package's own package.json, relative to the workspace root, such as a vendored copy's.
   * Only in `.override` and a hand-written key. Default: looked up from the workspace root;
   * `fromPackageJson` fills in the install its declaring file sees.
   */
  packageJson?: string;
}

/**
 * Paths are relative to the package in `shared` ('.' is the main entry), full names in
 * `sharedMappings`; `*` matches any characters.
 */
export interface SecondariesConfig {
  /**
   * `false` publishes every explicit `exports` entry of a package something reaches.
   * Default: `true`.
   */
  prune?: boolean;
  /** Lists the files under each wildcard export as entry points. Default: `false`. */
  glob?: boolean;
  /** Published even when nothing reaches them. */
  include?: string[];
  /** Never published; wins over everything else. */
  exclude?: string[];
}

/** A file with no package around it, published under its key; never looked up in node_modules. */
export interface CustomDependencyConfig extends Omit<
  DependencyConfig,
  'requiredVersion' | 'secondaries' | 'packageJson'
> {
  /** Relative to the workspace root. */
  entryPoint: string;
  /** Exact semver. */
  version: string;
  /** The file is ESM. Default: `false`. */
  esm?: boolean;
  /** `false` publishes it even when nothing imports it. Default: `true`. */
  prune?: boolean;
}

// A shared key's config with its versions resolved.
export type SharedEntryConfig = Omit<DependencyConfig, 'requiredVersion'> & {
  requiredVersion: string;
  version: string;
  // Absent on a custom entry, which has its own version.
  asked?: string | RequiredVersionConfig;
  prune?: false;
};

// A shared package's secondaries as normalize resolved them: paths relative to the package,
// without './', '.' for the main entry.
export interface NormalizedSecondaries {
  prune: boolean;
  include: string[];
  exclude: string[];
}

// A shared package's config, once for all its entry points.
export interface NormalizedDependencyConfig {
  singleton: boolean;
  strictVersion: boolean;
  requiredVersion: string;
  // The override, else the installed version; a custom entry's own.
  version: string;
  // The package's, else the top-level one.
  shareScope?: string;
  pool?: string;
  preload?: true;
  // Set only when the user set it.
  chunks?: boolean;
  build: 'package' | 'pool';
}

interface NormalizedEntryPoint {
  // Published whether or not anything reaches it: a custom entry with `prune: false`; after the
  // prune, also an entry point its package's secondaries publish unreached.
  prune?: false;
}

export interface NormalizedSharedPackage extends NormalizedDependencyConfig {
  // The config's requiredVersion, to settle the versions again; absent on a custom entry.
  asked?: string | RequiredVersionConfig;
  // The package's own package.json, absolute; absent on a custom entry.
  packageJson?: string;
  // Set only on a custom entry: the absolute file it bundles, instead of resolving its key.
  custom?: { file: string; esm: boolean };
  // Read by the prune; a custom entry has the default.
  secondaries: NormalizedSecondaries;
  // Specifier -> what differs per entry point, in the order normalize produced them. Empty when
  // `exclude` leaves out every entry point, or when the prune publishes none of a reached package.
  entryPoints: Record<string, NormalizedEntryPoint>;
}

/** Whole package name -> its config; looked up from the workspace root without `packageJson`. */
export type PackagesConfig = Record<string, DependencyConfig>;

export interface SharedDependenciesConfig {
  packages?: PackagesConfig;
  custom?: Record<string, CustomDependencyConfig>;
}

// Package name -> package, in the order of each package's first entry point. A custom entry is a
// package of its own, named by its key.
export type NormalizedSharedDependenciesConfig = Record<string, NormalizedSharedPackage>;
