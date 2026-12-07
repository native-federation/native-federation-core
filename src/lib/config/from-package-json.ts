import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';
import type {
  CustomDependencyConfig,
  DependencyConfig,
  ExternalConfigInput,
  PackagesOp,
  RecordedPackages,
} from '../domain/config/dependency-config.contract.js';
import { removedInV5 } from './migration-guide.js';
import { assertSkipNames } from './default-skip-list.js';

// Only the default: a cfg passed in keeps no `build`, until sharing/07 makes 'package' the default.
const DEFAULT_BASE: ExternalConfigInput = { build: 'package' };

export const fromPackageJson = (
  baseCfg: Omit<ExternalConfigInput, 'packageJson'> = DEFAULT_BASE,
  projectPath?: string | string[]
): PackageJsonDependenciesBuilder => {
  const projectPaths = projectPath === undefined ? ['.'] : [projectPath].flat();
  if (projectPaths.length === 0) {
    throw new Error(
      'fromPackageJson() got an empty projectPath list, so it would share nothing. Name a ' +
        "folder, or leave projectPath out to read the workspace root's package.json."
    );
  }
  return recording({ base: baseCfg, ops: [], projectPaths }, {});
};

type CustomEntries = Record<string, CustomDependencyConfig>;

// Every call returns a new builder, so two chains from one base never see each other's calls.
function recording(
  packages: RecordedPackages,
  custom: CustomEntries
): PackageJsonDependenciesBuilder {
  const add = (op: PackagesOp) => recording({ ...packages, ops: [...packages.ops, op] }, custom);
  const builder: PackageJsonDependenciesBuilder & { filter(): never } = {
    only: (names: string[]) => add({ kind: 'only', names }),
    skip: (names: string[]) => {
      assertSkipNames(names, '.skip()', ".skip(['name'])");
      return add({ kind: 'skip', names });
    },
    patch: (names: string[], cfg: Partial<Omit<DependencyConfig, 'packageJson'>>) =>
      add({ kind: 'patch', names, cfg }),
    override: (packages: Record<string, ExternalConfigInput>) =>
      add({ kind: 'override', packages }),
    custom: (entries: CustomEntries) => recording(packages, { ...custom, ...entries }),
    filter: () => {
      throw removedInV5('fromPackageJson().filter()', 'fromPackageJson().only([...])', 'filter');
    },
    get: () => ({ packages, custom }),
  };
  return builder;
}

/** @deprecated Removed: throws. Pass `fromPackageJson(cfg)` as `shared`. */
export function shareAll(..._removed: unknown[]): never {
  throw removedInV5('shareAll()', 'shared: fromPackageJson(cfg)', 'shared');
}

/** @deprecated Removed: throws. Use `fromPackageJson(cfg).only([...]).override({...})`. */
export function share(..._removed: unknown[]): never {
  throw removedInV5('share()', 'shared: fromPackageJson(cfg).only([...]).override({...})', 'share');
}
