import type { NFAdapterOptions } from '../domain/core/federation-options.contract.js';

type ProviderKey = keyof Pick<NFAdapterOptions, 'navigator' | 'analysis'>;

// Core branches only on whether a provider is there, never on which one it is.
export function requireProvider<K extends ProviderKey>(
  options: NFAdapterOptions,
  key: K,
  why: string
): NonNullable<NFAdapterOptions[K]> {
  const provider = options[key];
  if (provider) return provider;
  throw new Error(
    `${why} needs NFAdapterOptions.${key}, and the adapter passed none. Update the adapter to a ` +
      `version built for this core, or pass \`${key}: typescript${key[0]!.toUpperCase()}` +
      `${key.slice(1)}\` from @softarc/native-federation/typescript.`
  );
}
