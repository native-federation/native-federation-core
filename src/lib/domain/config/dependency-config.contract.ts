export interface AutoRequiredOptions {
  version?: 'auto' | string;
  /** Controls how the resolved package.json version is emitted.
   * - 'exact' => "1.2.3"
   * - '^' | '~' => '^1.2.3' or '~1.2.3'
   * - 'minor' => maps to '^' (allow minor bumps)
   * - 'patch' => maps to '~' (allow patch bumps)
   */
  range?: 'exact' | '^' | '~' | 'minor' | 'patch';
}

export interface DependencyConfig {
  singleton?: boolean;
  strictVersion?: boolean;
  requiredVersion?: string | AutoRequiredOptions;
  version?: string;
  // Which entry points besides the main one are published; see SecondariesConfig.
  secondaries?: SecondariesConfig;
  platform?: 'browser' | 'node';
  build?: 'separate' | 'package' | 'pool';
  pool?: string;
  chunks?: boolean;
  shareScope?: string;
  preload?: boolean;
  // Places the package outside node_modules; resolved from the workspace root. Only in
  // `.override` and a hand-written key, since it names one package.
  packageJson?: string;
}

// Paths are relative to the package, '.' is the main entry, and `*` matches any characters.
export interface SecondariesConfig {
  // false: publish every explicit `exports` entry of a package something reaches. Default true.
  prune?: boolean;
  // List the files under each wildcard export as entry points. Default false.
  glob?: boolean;
  // Published even when nothing reaches them.
  include?: string[];
  // Never published; wins over everything else.
  exclude?: string[];
}

// A file with no package around it, published under its key; it is never looked up in node_modules.
export interface CustomDependencyConfig extends Omit<
  DependencyConfig,
  'requiredVersion' | 'version' | 'secondaries' | 'packageJson'
> {
  entryPoint: string;
  version: string;
  esm?: boolean;
  // false: published even when nothing imports it.
  prune?: boolean;
}

// A shared key's config before normalize: a custom entry names its file.
export type SharedEntryConfig = DependencyConfig & {
  packageInfo?: { entryPoint: string; version: string; esm?: boolean };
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
  version?: string;
  shareScope?: string;
  pool?: string;
  preload?: true;
  // Set only when the user set it on a dependency with a bundle of its own.
  chunks?: boolean;
  build: 'default' | 'separate' | 'package' | 'pool';
}

interface NormalizedSharedEntry {
  // Published whether or not anything reaches it: a custom entry with `prune: false`; after the
  // prune, also an entry point its package's secondaries publish unreached.
  prune?: false;
}

interface NormalizedSharedFields extends NormalizedDependencyConfig {
  platform: 'browser' | 'node';
  // The package's own package.json, absolute; absent when it is not installed, and on a custom
  // entry.
  packageJson?: string;
  // The file a custom entry bundles, instead of resolving its key.
  packageInfo?: {
    entryPoint: string;
    version: string;
    esm: boolean;
  };
}

export interface NormalizedSharedPackage extends NormalizedSharedFields {
  // Read by the prune; a custom entry has the default.
  secondaries: NormalizedSecondaries;
  // Specifier -> what differs per entry point, in the order normalize produced them. Empty when
  // `exclude` leaves out every entry point, or when the prune publishes none of a reached package.
  entryPoints: Record<string, NormalizedSharedEntry>;
}

// One entry point with its package's config: the flat view readers that ask per specifier take
// (`sharedEntries`).
export interface SharedEntry extends NormalizedSharedFields, NormalizedSharedEntry {
  packageName: string;
}

// What `fromPackageJson()` records; normalize reads the package.json files.
export interface RecordedPackages {
  base: DependencyConfig;
  ops: PackagesOp[];
  projectPaths: string[];
}

export type PackagesOp =
  | { kind: 'only'; names: string[] }
  | { kind: 'skip'; names: string[] }
  | { kind: 'patch'; names: string[]; cfg: Partial<DependencyConfig> }
  | { kind: 'override'; packages: Record<string, DependencyConfig> };

// A recorded chain or a hand-written map; a map value is never an array, so `ops` tells them apart.
export type PackagesConfig = RecordedPackages | Record<string, DependencyConfig>;

export interface SharedDependenciesConfig {
  packages?: PackagesConfig;
  custom?: Record<string, CustomDependencyConfig>;
}

// Package name -> package, in the order of each package's first entry point. A custom entry is a
// package of its own, named by its key.
export type NormalizedSharedDependenciesConfig = Record<string, NormalizedSharedPackage>;
