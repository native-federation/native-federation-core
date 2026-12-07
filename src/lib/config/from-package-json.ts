import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';
import type {
  DependencyConfig,
  PackagesOp,
  RecordedPackages,
  ShareAllExternalsOptions,
  SharedDependenciesConfig,
  ShareExternalsOptions,
} from '../domain/config/dependency-config.contract.js';
import type { SkipList } from '../domain/config/skip-list.contract.js';

const DEFAULT_BASE: ShareAllExternalsOptions = {
  singleton: true,
  strictVersion: true,
  requiredVersion: 'auto',
  build: 'package',
};

export const fromPackageJson = (
  baseCfg: ShareAllExternalsOptions = DEFAULT_BASE,
  projectPath?: string | string[]
): PackageJsonDependenciesBuilder =>
  recording({
    base: baseCfg,
    ops: [],
    // None: the folder of the adapter's packageJson option, else the workspace root.
    projectPaths: projectPath === undefined ? [] : [projectPath].flat(),
  });

// Every call returns a new builder, so two chains from one base never see each other's calls.
function recording(packages: RecordedPackages): PackageJsonDependenciesBuilder {
  const add = (op: PackagesOp) => recording({ ...packages, ops: [...packages.ops, op] });
  const only = (names: string[]) => add({ kind: 'only', names: [...names] });
  const builder: PackageJsonDependenciesBuilder = {
    only,
    filter: only,
    skip: (names: SkipList) => add({ kind: 'skip', names: [...names] }),
    patch: (names: string[], cfg: Partial<DependencyConfig>) =>
      add({ kind: 'patch', names: [...names], cfg: { ...cfg } }),
    override: (overrides: ShareExternalsOptions) =>
      add({ kind: 'override', packages: { ...overrides } }),
    get: () => ({
      packages: { ...packages, ops: [...packages.ops], projectPaths: [...packages.projectPaths] },
      custom: {},
    }),
  };
  return builder;
}

/** @deprecated Pass `fromPackageJson(cfg)` as `shared`. */
export function shareAll(
  config: ShareAllExternalsOptions,
  opts: { skipList?: SkipList; projectPath?: string; overrides?: ShareExternalsOptions } = {}
): SharedDependenciesConfig {
  return fromPackageJson(config, opts.projectPath)
    .skip(opts.skipList ?? [])
    .override(opts.overrides ?? {})
    .get();
}

/** @deprecated Use `fromPackageJson().only([...]).override({...})`, each override a complete config. */
export function share(
  configuredShareObjects: ShareExternalsOptions,
  projectPath?: string,
  skipList: SkipList = []
): SharedDependenciesConfig {
  return fromPackageJson({}, projectPath || undefined)
    .only(Object.keys(configuredShareObjects))
    .skip(skipList)
    .override(configuredShareObjects)
    .get();
}
