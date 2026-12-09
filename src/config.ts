export * from './lib/domain/config/index.js';

export { withNativeFederation } from './lib/config/with-native-federation.js';
export {
  /** @deprecated Set `requiredVersion: 'auto'` on the shared entry; removed in v5. */
  setInferVersion,
} from './lib/config/version-lookup.js';
export { share, shareAll, fromPackageJson } from './lib/config/from-package-json.js';
export { fromTsConfig, mappingsFromWorkspace } from './lib/typescript/from-ts-config.js';
