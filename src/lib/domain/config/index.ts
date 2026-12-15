export type {
  ExternalConfig,
  IncludeSecondariesOptions,
  ResolvedExternalConfig,
  ResolvedSharedExternalsConfig,
  SharedExternalsConfig,
  ShareAllExternalsOptions,
  ShareExternalsOptions,
} from './external-config.contract.js';
export type {
  ConfigBuilder,
  PackageJsonExternalsBuilder,
  WorkspaceMappingsBuilder,
} from './config-builders.contract.js';
export type {
  FederationConfig,
  MappingConfigInput,
  SharedMappingEntry,
  /** @deprecated Use `mappingsFromWorkspace().package(prefix, cfg)`. */
  SharedMappingPackageEntry,
} from './federation-config.contract.js';
export type { PreparedSkipList, SkipFn, SkipList, SkipListEntry } from './skip-list.contract.js';
