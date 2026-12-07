import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';
import type {
  DependencyConfig,
  PackagesOp,
  RecordedPackages,
  ShareAllExternalsOptions,
  ShareExternalsOptions,
} from '../domain/config/dependency-config.contract.js';
import type { SkipList } from '../domain/config/skip-list.contract.js';
import { removedInV5 } from './migration-guide.js';

const DEFAULT_BASE: ShareAllExternalsOptions = {
  singleton: true,
  strictVersion: true,
  requiredVersion: 'auto',
  build: 'package',
};

export const fromPackageJson = (
  baseCfg: ShareAllExternalsOptions = DEFAULT_BASE,
  projectPath?: string | string[]
): PackageJsonDependenciesBuilder => {
  const projectPaths = projectPath === undefined ? ['.'] : [projectPath].flat();
  if (projectPaths.length === 0) {
    throw new Error(
      'fromPackageJson() got an empty projectPath list, so it would share nothing. Name a ' +
        "folder, or leave projectPath out to read the workspace root's package.json."
    );
  }
  return recording({ base: baseCfg, ops: [], projectPaths });
};

// Every call returns a new builder, so two chains from one base never see each other's calls.
function recording(packages: RecordedPackages): PackageJsonDependenciesBuilder {
  const add = (op: PackagesOp) => recording({ ...packages, ops: [...packages.ops, op] });
  const builder: PackageJsonDependenciesBuilder & { filter(): never } = {
    only: (names: string[]) => add({ kind: 'only', names }),
    skip: (names: SkipList) => add({ kind: 'skip', names }),
    patch: (names: string[], cfg: Partial<DependencyConfig>) => add({ kind: 'patch', names, cfg }),
    override: (overrides: ShareExternalsOptions) => add({ kind: 'override', packages: overrides }),
    filter: () => {
      throw removedInV5('fromPackageJson().filter()', 'fromPackageJson().only([...])', 'filter');
    },
    get: () => ({ packages, custom: {} }),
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
