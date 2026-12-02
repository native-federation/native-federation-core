// The ./typescript providers over a spec's own io, as an adapter passes them in NFAdapterOptions.
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import { createTypescriptNavigator } from '../navigator.js';
import { createTypescriptAnalysis } from '../analysis.js';

export function typescriptFactories(
  io: FileReaderPort
): Required<Pick<NFAdapterOptions, 'navigator' | 'analysis'>> {
  return {
    navigator: async ctx => createTypescriptNavigator(io, ctx),
    analysis: async () => createTypescriptAnalysis(io),
  };
}
