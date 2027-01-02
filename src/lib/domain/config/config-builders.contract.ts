import type {
  CustomDependencyConfig,
  DependencyConfig,
  SharedDependenciesConfig,
} from './dependency-config.contract.js';
import type { MappingPackageConfig, SharedMappingsConfig } from './federation-config.contract.js';

/** A config field takes this builder or the value its `get()` resolves to. */
export interface ConfigBuilder<T> {
  /** Core calls it when the build starts; never call it in the config. */
  get(context: { workspaceRoot: string }): Promise<T>;
}

/**
 * Calls apply in the order written, and each name is checked when its call runs. A name is a package
 * key that covers the keys under it at a '/'; a `*` in it is literal.
 */
export interface PackageJsonDependenciesBuilder extends ConfigBuilder<SharedDependenciesConfig> {
  /** Keeps only these packages. Throws on a name that matches nothing. */
  only(names: string[]): PackageJsonDependenciesBuilder;
  /** Leaves these packages out. Throws on a name with a `*` that matches nothing. */
  skip(names: string[]): PackageJsonDependenciesBuilder;
  /** Replaces each package's config with its own, without the base, adding it if missing. */
  override(packages: Record<string, DependencyConfig>): PackageJsonDependenciesBuilder;
  /** Merges `cfg` into these packages' config. Throws on a name that matches nothing. */
  patch(
    names: string[],
    cfg: Partial<Omit<DependencyConfig, 'packageJson'>>
  ): PackageJsonDependenciesBuilder;
  /**
   * Shares single files with no package around them; a later call wins per key. The other calls leave
   * them alone.
   */
  custom(entries: Record<string, CustomDependencyConfig>): PackageJsonDependenciesBuilder;
}

/**
 * Calls apply in the order written, and each name is checked when its call runs; names are package
 * keys, as in `fromPackageJson`.
 */
export interface TsConfigMappingsBuilder extends ConfigBuilder<SharedMappingsConfig> {
  /** Keeps only these packages. Throws on a name no paths key yields. */
  only(names: string[]): TsConfigMappingsBuilder;
  /** Leaves these packages out. Throws on a name with a `*` that no paths key yields. */
  skip(names: string[]): TsConfigMappingsBuilder;
  /** Merges `cfg` into these packages' config. Throws on a name no paths key yields. */
  patch(names: string[], cfg: Omit<MappingPackageConfig, 'entries'>): TsConfigMappingsBuilder;
  /**
   * Moves every entry at or under `name` into one package, with the settings its keys share and `cfg`
   * merged in. Throws when their settings differ. Carved out of an earlier `.package()`, it takes the
   * version and `secondaries` of the base instead.
   */
  package(name: string, cfg?: Omit<MappingPackageConfig, 'entries'>): TsConfigMappingsBuilder;
}
