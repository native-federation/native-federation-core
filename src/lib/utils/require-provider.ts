import type { NFAdapterOptions } from '../domain/core/federation-options.contract.js';

export function requireProvider(
  { provider }: NFAdapterOptions,
  why: string
): NonNullable<NFAdapterOptions['provider']> {
  if (provider) return provider;
  throw new Error(
    `${why} needs NFAdapterOptions.provider, and the adapter passed none. Update the adapter to a ` +
      'version built for this core, or pass `provider: typescriptProvider({ tsConfig })` from ' +
      '@softarc/native-federation-typescript.'
  );
}
