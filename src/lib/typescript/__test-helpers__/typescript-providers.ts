// The ./typescript providers over a spec's own io, as an adapter passes them in NFAdapterOptions.
import * as path from 'path';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import type { ModuleAnalysis, ModuleNavigator } from '../../domain/core/providers.contract.js';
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

// The instances normalize leaves on the FederationCache, for a spec that builds the cache itself.
export function typescriptInstances(
  io: FileReaderPort,
  workspaceRoot = path.resolve('/')
): { navigator: ModuleNavigator; analysis: ModuleAnalysis } {
  return {
    navigator: createTypescriptNavigator(io, { workspaceRoot, aliasSource: null, tsConfig: null }),
    analysis: createTypescriptAnalysis(io),
  };
}
