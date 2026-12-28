// The ./typescript provider over a spec's own io, as an adapter passes it in NFAdapterOptions.
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import { createTypescriptNavigator } from '../navigator.js';
import { createTypescriptAnalysis } from '../analysis.js';
import { type ParseFile, parseFresh } from '../host.js';

export const typescriptOptions = (
  io: FileReaderPort
): Required<Pick<NFAdapterOptions, 'provider'>> => ({
  provider: async options => ({
    ...createTypescriptNavigator(io, options),
    ...createTypescriptAnalysis(io),
  }),
});

// A parse for createTypescriptAnalysis that counts, per file, the parses the provider could not
// serve from its last program.
export function countingParse(): {
  parse: ParseFile;
  parsed: (file: string) => number;
  total: () => number;
} {
  const counts = new Map<string, number>();
  return {
    parse: (file, text) => {
      counts.set(file, (counts.get(file) ?? 0) + 1);
      return parseFresh(file, text);
    },
    parsed: file => counts.get(file) ?? 0,
    total: () => [...counts.values()].reduce((a, b) => a + b, 0),
  };
}
