import type {
  CustomDependencyConfig,
  DependencyConfig,
  SharedDependenciesConfig,
} from './dependency-config.contract.js';
import type { MappingPackageConfig, SharedMappingsConfig } from './federation-config.contract.js';

// `withNativeFederation` accepts a builder wherever it accepts the value `get()` resolves to.
export interface ConfigBuilder<T> {
  get(context: { workspaceRoot: string }): Promise<T>;
}

// Reads its files in get(), which normalize calls.
export interface PackageJsonDependenciesBuilder extends ConfigBuilder<SharedDependenciesConfig> {
  only(names: string[]): PackageJsonDependenciesBuilder;
  skip(names: string[]): PackageJsonDependenciesBuilder;
  override(packages: Record<string, DependencyConfig>): PackageJsonDependenciesBuilder;
  patch(
    names: string[],
    cfg: Partial<Omit<DependencyConfig, 'packageJson'>>
  ): PackageJsonDependenciesBuilder;
  // Merges into the entries of earlier calls; the later call wins per name.
  custom(entries: Record<string, CustomDependencyConfig>): PackageJsonDependenciesBuilder;
}

// Names are package keys, as in fromPackageJson; `entries` come from the tsconfig `paths`.
export interface TsConfigMappingsBuilder extends ConfigBuilder<SharedMappingsConfig> {
  only(names: string[]): TsConfigMappingsBuilder;
  skip(names: string[]): TsConfigMappingsBuilder;
  patch(names: string[], cfg: Omit<MappingPackageConfig, 'entries'>): TsConfigMappingsBuilder;
  // Moves every entry at or under `name` into one package, from the base cfg.
  package(name: string, cfg?: Omit<MappingPackageConfig, 'entries'>): TsConfigMappingsBuilder;
}
