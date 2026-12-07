import type {
  DependencyConfig,
  SharedDependenciesConfig,
  ShareExternalsOptions,
} from './dependency-config.contract.js';
import type { MappingConfigInput, SharedMappingEntry } from './federation-config.contract.js';
import type { SkipList } from './skip-list.contract.js';

// `withNativeFederation` accepts a builder wherever it accepts the value `get()` returns.
export interface ConfigBuilder<T> {
  get(): T;
}

// Records its calls and reads nothing; normalize reads the package.json files when the build starts.
export interface PackageJsonDependenciesBuilder extends ConfigBuilder<SharedDependenciesConfig> {
  only(patterns: string[]): PackageJsonDependenciesBuilder;
  /** @deprecated Use `.only()`, which it is the same as. */
  filter(patterns: string[]): PackageJsonDependenciesBuilder;
  skip(externals: SkipList): PackageJsonDependenciesBuilder;
  override(externals: ShareExternalsOptions): PackageJsonDependenciesBuilder;
  patch(patterns: string[], cfg: Partial<DependencyConfig>): PackageJsonDependenciesBuilder;
}

export interface WorkspaceMappingsBuilder extends ConfigBuilder<SharedMappingEntry[]> {
  only(patterns: string[]): WorkspaceMappingsBuilder;
  filter(patterns: string[]): WorkspaceMappingsBuilder;
  patch(patterns: string[], cfg: Partial<MappingConfigInput>): WorkspaceMappingsBuilder;
  package(prefix: string, cfg?: Omit<MappingConfigInput, 'build'>): WorkspaceMappingsBuilder;
}
