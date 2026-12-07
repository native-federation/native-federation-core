import type {
  CustomDependencyConfig,
  DependencyConfig,
  ExternalConfigInput,
  SharedDependenciesConfig,
} from './dependency-config.contract.js';
import type { MappingConfigInput, SharedMappingEntry } from './federation-config.contract.js';

// `withNativeFederation` accepts a builder wherever it accepts the value `get()` returns.
export interface ConfigBuilder<T> {
  get(): T;
}

// Records its calls and reads nothing; normalize reads the package.json files when the build starts.
export interface PackageJsonDependenciesBuilder extends ConfigBuilder<SharedDependenciesConfig> {
  only(names: string[]): PackageJsonDependenciesBuilder;
  skip(names: string[]): PackageJsonDependenciesBuilder;
  override(packages: Record<string, ExternalConfigInput>): PackageJsonDependenciesBuilder;
  patch(
    names: string[],
    cfg: Partial<Omit<DependencyConfig, 'packageJson'>>
  ): PackageJsonDependenciesBuilder;
  // Merges into the entries of earlier calls; the later call wins per name.
  custom(entries: Record<string, CustomDependencyConfig>): PackageJsonDependenciesBuilder;
}

export interface WorkspaceMappingsBuilder extends ConfigBuilder<SharedMappingEntry[]> {
  only(patterns: string[]): WorkspaceMappingsBuilder;
  filter(patterns: string[]): WorkspaceMappingsBuilder;
  patch(patterns: string[], cfg: Partial<MappingConfigInput>): WorkspaceMappingsBuilder;
  package(prefix: string, cfg?: Omit<MappingConfigInput, 'build'>): WorkspaceMappingsBuilder;
}
