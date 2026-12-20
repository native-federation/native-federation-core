export * from './lib/domain/config/index.js';

export { withNativeFederation } from './lib/config/with-native-federation.js';
export { share, shareAll, fromPackageJson } from './lib/config/from-package-json.js';
export { fromTsConfig, mappingsFromWorkspace } from './lib/typescript/from-ts-config.js';
export { versionFromPackageJson } from './lib/config/version-from-package-json.js';
