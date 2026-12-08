// The config helpers a spec calls, bound to the spec's io, so a spec never reads the real disk by
// mistake. Until the helpers take a file, `fromPackageJson(from, base)` reads the folder of `from`.
import * as path from 'path';
import type { IoPort } from '../../domain/utils/io-port.contract.js';
import type { DependencyConfig } from '../../domain/config/dependency-config.contract.js';
import type { PackageJsonDependenciesBuilder } from '../../domain/config/config-builders.contract.js';
import { fromPackageJson } from '../from-package-json.js';

export interface ConfigHelpers {
  fromPackageJson(
    from: string | string[],
    base?: Omit<DependencyConfig, 'packageJson'>
  ): PackageJsonDependenciesBuilder;
}

export const helpersFor = (_io: IoPort): ConfigHelpers => ({
  fromPackageJson: (from, base) =>
    fromPackageJson(
      base,
      [from].flat().map(file => path.dirname(file))
    ),
});
