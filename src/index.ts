export {
  /** @deprecated Use `federationBuilder.init()` and the builder it resolves to. */
  setBuildAdapter,
} from './lib/core/build/build-adapter.js';

export {
  /** @deprecated Use `federationBuilder.init()` and the builder it resolves to. */
  buildForFederation,
} from './lib/core/build/build-for-federation.js';
export {
  /** @deprecated Use `federationBuilder.init()` and the builder it resolves to. */
  rebuildForFederation,
} from './lib/core/build/rebuild-for-federation.js';
export {
  /**
   * @deprecated Use `federationBuilder`, which creates the cache; keep a bundler cache in your adapter.
   * `init` always uses the default cache folder; keep this call if you need another.
   */
  createFederationCache,
} from './lib/core/cache/federation-cache.js';
export {
  /** @deprecated Use `federationBuilder.init()` and the builder it resolves to, whose `build()` runs this step. */
  bundleExposedAndMappings,
} from './lib/core/build/bundle-exposed-and-mappings.js';
export {
  /** @deprecated Use `externals` on the builder `federationBuilder.init()` resolves to. */
  getExternals,
} from './lib/core/build/get-externals.js';
export {
  /** @deprecated Use `federationBuilder.init()` and the builder it resolves to; keep a bundler cache in your adapter. */
  normalizeFederationOptions,
} from './lib/core/normalize-options.js';
export {
  /** @deprecated Use `federationBuilder.init()` and the builder it resolves to, whose `build()` writes remoteEntry.json. */
  writeFederationInfo,
} from './lib/core/output/write-federation-info.js';
export {
  type BuildHelperParams,
  type FederationBuilder,
  federationBuilder,
} from './lib/core/federation-builder.js';

export * from './domain.js';
