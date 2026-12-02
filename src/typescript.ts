// The TypeScript providers an adapter passes as NFAdapterOptions `navigator` and `analysis`.
// TypeScript loads on the first call, not on import.
import type {
  ModuleAnalysis,
  ModuleNavigator,
  ProviderContext,
} from './lib/domain/core/providers.contract.js';
import { nodeIo } from './lib/utils/io/node-io-adapter.js';

export async function typescriptNavigator(ctx: ProviderContext): Promise<ModuleNavigator> {
  const { createTypescriptNavigator } = await import('./lib/typescript/navigator.js');
  return createTypescriptNavigator(nodeIo, ctx);
}

export async function typescriptAnalysis(): Promise<ModuleAnalysis> {
  const { createTypescriptAnalysis } = await import('./lib/typescript/analysis.js');
  return createTypescriptAnalysis(nodeIo);
}
