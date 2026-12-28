import type { NFAdapterOptions } from '../domain/core/federation-options.contract.js';

export function requireAnalyzer(
  { analyzer }: NFAdapterOptions,
  why: string
): NonNullable<NFAdapterOptions['analyzer']> {
  if (analyzer) return analyzer;
  throw new Error(
    `${why} needs NFAdapterOptions.analyzer, and the adapter passed none. Update the adapter to a ` +
      'version built for this core, or pass `analyzer: typescriptAnalyzer({ tsConfig })` from ' +
      '@softarc/native-federation-typescript-analyzer.'
  );
}
