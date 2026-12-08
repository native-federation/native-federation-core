// The config helpers a spec calls, bound to the spec's io, so a spec never reads the real disk by
// mistake.
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { DependencyConfig } from '../../domain/config/dependency-config.contract.js';
import type { PackageJsonDependenciesBuilder } from '../../domain/config/config-builders.contract.js';
import { fromPackageJsonCore } from '../from-package-json.js';

export interface ConfigHelpers {
  fromPackageJson(
    from: string | string[],
    base?: Omit<DependencyConfig, 'packageJson'>
  ): PackageJsonDependenciesBuilder;
}

export const helpersFor = (io: FileReaderPort): ConfigHelpers => ({
  fromPackageJson: (from, base) => fromPackageJsonCore(io, from, base),
});
