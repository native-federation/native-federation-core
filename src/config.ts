export * from './lib/domain/config/index.js';

export { withNativeFederation } from './lib/config/with-native-federation.js';
export {
  /** @deprecated Not needed: core resolves the tsconfig itself. */
  findRootTsConfigJson,
} from './lib/config/project-paths.js';
export {
  /** @deprecated Set `requiredVersion: 'auto'` on the shared entry. */
  setInferVersion,
} from './lib/config/version-lookup.js';
export {
  /** @deprecated Use `fromPackageJson().only([...]).override({...})` instead, each override a complete config. */
  share,
  /** @deprecated Pass `fromPackageJson(cfg)` as `shared`; `.skip()` and `.override()` replace the options. */
  shareAll,
  fromPackageJson,
} from './lib/config/share-utils.js';
export { mappingsFromWorkspace } from './lib/config/mapping-utils.js';
export { DEFAULT_SKIP_LIST } from './lib/config/default-skip-list.js';
