// The config helpers a spec calls, bound to the spec's io, so a spec never reads the real disk by
// mistake.
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { DependencyConfig } from '../../domain/config/dependency-config.contract.js';
import type {
  PackageJsonDependenciesBuilder,
  WorkspaceMappingsBuilder,
} from '../../domain/config/config-builders.contract.js';
import type { MappingConfigInput } from '../../domain/config/federation-config.contract.js';
import { fromPackageJsonCore } from '../from-package-json.js';
import { mappingsFromWorkspace } from '../mapping-utils.js';

export interface ConfigHelpers {
  fromPackageJson(
    from: string | string[],
    base?: Omit<DependencyConfig, 'packageJson'>
  ): PackageJsonDependenciesBuilder;
  fromTsConfig(from: string, base?: MappingConfigInput): WorkspaceMappingsBuilder;
}

export const helpersFor = (io: FileReaderPort): ConfigHelpers => ({
  fromPackageJson: (from, base) => fromPackageJsonCore(io, from, base),
  // Until fromTsConfig lands: the 4.x builder reads the tsconfig the adapter passes, so a row whose
  // `from` named another file would change meaning when the real helper takes over.
  fromTsConfig: (from, base) => {
    if (from !== 'tsconfig.json') throw new Error(`The fromTsConfig shim reads only tsconfig.json`);
    return mappingsFromWorkspace(base);
  },
});
