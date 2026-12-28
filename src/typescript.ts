import type {
  ModuleAnalysis,
  ModuleNavigator,
  ProviderOptions,
} from './lib/domain/core/providers.contract.js';
import { diskReader } from './lib/typescript/file-reader.js';

/** The `provider` for `NFAdapterOptions`; TypeScript loads on the first call, not on import. */
export async function typescriptProvider(
  options: ProviderOptions
): Promise<ModuleNavigator & ModuleAnalysis> {
  const [{ createTypescriptNavigator }, { createTypescriptAnalysis }] = await Promise.all([
    import('./lib/typescript/navigator.js'),
    import('./lib/typescript/analysis.js'),
  ]);
  return {
    ...createTypescriptNavigator(diskReader, options),
    ...createTypescriptAnalysis(diskReader),
  };
}
