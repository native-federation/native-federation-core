// The config helpers a spec calls, bound to the spec's io, so a spec never reads the real disk by
// mistake.
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { DependencyConfig } from '../../domain/config/dependency-config.contract.js';
import type {
  PackageJsonDependenciesBuilder,
  TsConfigMappingsBuilder,
} from '../../domain/config/config-builders.contract.js';
import type { MappingPackageConfig } from '../../domain/config/federation-config.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import type { BuilderContext } from '../select-packages.js';
import { fromPackageJsonCore } from '../from-package-json.js';
import { fromTsConfigCore } from '../from-ts-config.js';

// The context normalize gives a builder's get().
export const contextFor = (
  workspaceRoot: string,
  navigator: NonNullable<NFAdapterOptions['navigator']>
): BuilderContext => ({
  workspaceRoot,
  readAliases: async aliasSource =>
    (await navigator({ workspaceRoot, aliasSource, tsConfig: null })).aliases(),
});

export interface ConfigHelpers {
  fromPackageJson(
    from: string | string[],
    base?: Omit<DependencyConfig, 'packageJson'>
  ): PackageJsonDependenciesBuilder;
  fromTsConfig(from: string, base?: Omit<MappingPackageConfig, 'entries'>): TsConfigMappingsBuilder;
}

export const helpersFor = (io: FileReaderPort): ConfigHelpers => ({
  fromPackageJson: (from, base) => fromPackageJsonCore(io, from, base),
  fromTsConfig: (from, base) => fromTsConfigCore(io, from, base),
});
