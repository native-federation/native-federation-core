export { setBuildAdapter } from './lib/core/build/build-adapter.js';

export { buildForFederation } from './lib/core/build/build-for-federation.js';
export { rebuildForFederation } from './lib/core/build/rebuild-for-federation.js';
export { getBareImports } from './lib/core/build/get-bare-imports.js';
export { normalizeFederationOptions } from './lib/core/normalize-options.js';
export {
  type BuildHelperParams,
  type FederationBuilder,
  federationBuilder,
} from './lib/core/federation-builder.js';

export * from './domain.js';
