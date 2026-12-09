export * from './lib/domain/config/index.js';

export { withNativeFederation } from './lib/config/with-native-federation.js';
/** @deprecated Set `requiredVersion: 'auto'` on the shared entry; removed in v5. */
export function setInferVersion(_infer: boolean): void {}
export { share, shareAll, fromPackageJson } from './lib/config/from-package-json.js';
export { fromTsConfig, mappingsFromWorkspace } from './lib/typescript/from-ts-config.js';
