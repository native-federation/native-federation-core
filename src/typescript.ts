import type {
  ModuleAnalysis,
  ModuleNavigator,
  ProviderOptions,
} from './lib/domain/core/providers.contract.js';
import { nodeIo } from './lib/utils/io/node-io-adapter.js';

/** The `navigator` for `NFAdapterOptions`; TypeScript loads on the first call, not on import. */
export async function typescriptNavigator(options: ProviderOptions): Promise<ModuleNavigator> {
  const { createTypescriptNavigator } = await import('./lib/typescript/navigator.js');
  return createTypescriptNavigator(nodeIo, options);
}

/** The `analysis` for `NFAdapterOptions`; TypeScript loads on the first call, not on import. */
export async function typescriptAnalysis(): Promise<ModuleAnalysis> {
  const { createTypescriptAnalysis } = await import('./lib/typescript/analysis.js');
  return createTypescriptAnalysis(nodeIo);
}
