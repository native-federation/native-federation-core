export * from './lib/domain/config/index.js';

export { withNativeFederation } from './lib/config/with-native-federation.js';
export {
  /** @deprecated Set `requiredVersion: 'auto'` on the shared entry; removed in v5. */
  setInferVersion,
} from './lib/config/version-lookup.js';
export { share, shareAll, fromPackageJson } from './lib/config/from-package-json.js';
export { mappingsFromWorkspace } from './lib/config/mapping-utils.js';
export { DEFAULT_SKIP_LIST } from './lib/config/default-skip-list.js';
