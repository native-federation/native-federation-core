// The config helpers a spec calls, bound to the spec's io, so a spec never reads the real disk by
// mistake.
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type {
  DependencyConfig,
  SharedDependenciesConfig,
} from '../../domain/config/dependency-config.contract.js';
import type {
  ConfigBuilder,
  PackageJsonDependenciesBuilder,
} from '../../domain/config/config-builders.contract.js';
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

// What normalize's get() step does to `shared`: a builder becomes the object it resolves to.
export const sharedOf = async (
  shared: SharedDependenciesConfig | ConfigBuilder<SharedDependenciesConfig> | undefined,
  workspaceRoot: string
): Promise<SharedDependenciesConfig | undefined> =>
  typeof (shared as Partial<ConfigBuilder<unknown>> | undefined)?.get === 'function'
    ? (shared as ConfigBuilder<SharedDependenciesConfig>).get({ workspaceRoot })
    : (shared as SharedDependenciesConfig | undefined);
