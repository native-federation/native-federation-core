// Browser-safe subset of the `./internal` entrypoint.

export { AbortedError } from '../lib/utils/errors.js';

export { densifyExternals, toDenseSharedInfoFormat } from '../lib/core/output/densify-externals.js';
export {
  isInSkipList,
  prepareSkipList,
} from '../lib/config/default-skip-list.js';

export type { PathToImport } from '../lib/domain/utils/mapped-path.contract.js';
export type {
  NormalizedDependencyConfig,
  NormalizedSharedDependenciesConfig,
} from '../lib/domain/config/dependency-config.contract.js';
export type {
  DeclaredFederationConfig,
  NormalizedFederationConfig,
} from '../lib/domain/config/federation-config.contract.js';
