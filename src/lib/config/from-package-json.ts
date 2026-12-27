import * as path from 'path';
import semver from 'semver';
import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';
import type {
  CustomDependencyConfig,
  DependencyConfig,
  PackagesConfig,
} from '../domain/config/dependency-config.contract.js';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { quotedList } from '../utils/format-list.js';
import { isOutsideNodeModules, isUnderDir } from '../utils/path-patterns.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import { removedInV5 } from './migration-guide.js';
import { readDependencySources, type DependencySource } from './dependency-sources.js';
import { assertNotPlacedMany } from './placed-packages.js';
import {
  assertSkipNames,
  assertWholePackages,
  matchesAny,
  patched,
  withPackageDefaults,
  workspaceRootOf,
} from './select-packages.js';

// They load before the import map, so sharing one breaks the page; an `.override` may still add one.
const RUNTIME_PACKAGES = [
  'es-module-shims',
  '@softarc/native-federation-orchestrator',
  '@softarc/native-federation-runtime',
  'vanilla-native-federation',
];

type BaseConfig = Omit<DependencyConfig, 'packageJson'>;
type CustomEntries = Record<string, CustomDependencyConfig>;
type Packages = Map<string, DependencyConfig>;

// A call as `.get` replays it; `names` are the ones the checks after the replay read.
interface Step {
  verb: 'only' | 'skip' | 'patch' | 'override';
  names: readonly string[];
  run(packages: Packages): Packages;
}

interface Source {
  io: FileReaderPort;
  files: readonly string[];
  base: BaseConfig;
}

/**
 * Shares the dependencies of these package.json files, relative to the workspace root, each with
 * `base`; the first file that declares a name wins.
 */
export const fromPackageJson = (
  from: string | string[],
  base?: BaseConfig
): PackageJsonDependenciesBuilder => fromPackageJsonCore(nodeIo, from, base);

export function fromPackageJsonCore(
  io: FileReaderPort,
  from: string | string[],
  base: BaseConfig = {}
): PackageJsonDependenciesBuilder {
  if (typeof from !== 'string' && !Array.isArray(from)) {
    throw removedInV5(
      'fromPackageJson(cfg, projectPath?)',
      "fromPackageJson('package.json', cfg), naming the file relative to the workspace root (a " +
        "projectPath 'apps/x' is 'apps/x/package.json')",
      'shared'
    );
  }
  const files = [from].flat();
  if (files.length === 0) {
    throw new Error(
      'fromPackageJson([]) names no package.json, so it would share nothing. Name one, such as ' +
        "fromPackageJson('package.json')."
    );
  }
  assertNotPlacedMany(base, 'The fromPackageJson() cfg');
  return chain({ io, files, base }, [], {});
}

// Every call returns a new builder, so two chains from one base never see each other's calls.
function chain(
  source: Source,
  steps: readonly Step[],
  custom: CustomEntries
): PackageJsonDependenciesBuilder {
  const add = (step: Step) => chain(source, [...steps, step], custom);
  const builder: PackageJsonDependenciesBuilder & { filter(): never } = {
    only: (names: string[]) => {
      assertWholePackages(names, '.only()');
      return add({
        verb: 'only',
        names,
        run: packages => new Map([...packages].filter(([key]) => matchesAny(key, names))),
      });
    },
    skip: (names: string[]) => {
      assertSkipNames(names);
      assertWholePackages(names, '.skip()', 'exclude');
      return add({
        verb: 'skip',
        names,
        run: packages => new Map([...packages].filter(([key]) => !matchesAny(key, names))),
      });
    },
    patch: (names: string[], cfg: Partial<BaseConfig>) => {
      assertWholePackages(names, '.patch()');
      assertNotPlacedMany(cfg, '.patch()');
      return add({
        verb: 'patch',
        names,
        run: packages =>
          new Map(
            [...packages].map(([key, entry]) => [
              key,
              matchesAny(key, names) ? patched(entry, cfg) : entry,
            ])
          ),
      });
    },
    override: (overrides: Record<string, DependencyConfig>) => {
      const keys = Object.keys(overrides);
      assertWholePackages(keys, '.override()');
      return add({
        verb: 'override',
        // A package placed with `packageJson` brings its own package.json, so it needs no declaration.
        names: keys.filter(key => overrides[key]!.packageJson === undefined),
        // Moved to the end, where 4.x listed every override.
        run: packages =>
          new Map([
            ...[...packages].filter(([key]) => !keys.includes(key)),
            ...Object.entries(overrides).map(
              ([key, cfg]) => [key, withPackageDefaults(cfg)] as const
            ),
          ]),
      });
    },
    custom: (entries: CustomEntries) => chain(source, steps, { ...custom, ...entries }),
    filter: () => {
      throw removedInV5(
        'fromPackageJson().filter()',
        "fromPackageJson('package.json').only([...])",
        'filter'
      );
    },
    get: async context => ({ packages: read(source, steps, context), custom }),
  };
  return builder;
}

function read(
  { io, files, base }: Source,
  steps: readonly Step[],
  context: { workspaceRoot: string } | undefined
): PackagesConfig {
  const workspaceRoot = workspaceRootOf(context, 'fromPackageJson');
  const absolute = files.map(file => path.resolve(workspaceRoot, file));
  const sources = readDependencySources(io, absolute);
  const cfg = withPackageDefaults(base);
  const seeded: Packages = new Map(
    [...sources.keys()].filter(name => !matchesAny(name, RUNTIME_PACKAGES)).map(name => [name, cfg])
  );
  const packages = steps.reduce((state, step) => step.run(state), seeded);
  assertNamesDeclared(steps, packages, { names: new Set(sources.keys()), files: absolute });
  const repo = createPackageJsonRepository(io);
  const folders = new Map(absolute.map(file => [file, realFolder(io, workspaceRoot, file)]));
  return Object.fromEntries(
    [...packages].map(([key, entry]) => {
      const source = sources.get(key);
      const folder = source && folders.get(source.packageJson);
      const cfg = withDeclaredInstall(key, entry, folder, repo);
      const file = cfg.packageJson && path.resolve(workspaceRoot, cfg.packageJson);
      const misfit = source && file && isMisfitCheckout(source.range, file, io, repo);
      return [key, misfit ? cfg : withDeclaredRange(cfg, source)];
    })
  );
}

// Where Node and the bundler look up from, as disk spells it. Under the root it keeps the root's own
// spelling, since the shared cache key holds paths relative to the root.
function realFolder(io: FileReaderPort, workspaceRoot: string, file: string): string {
  const real = io.realpathNative(path.dirname(file));
  const realRoot = io.realpathNative(workspaceRoot);
  return isUnderDir(real, realRoot)
    ? path.join(workspaceRoot, path.relative(realRoot, real))
    : real;
}

// One that is not installed stays unplaced: normalize throws, unless an external covers it.
function withDeclaredInstall(
  key: string,
  cfg: DependencyConfig,
  folder: string | undefined,
  repo: PackageJsonRepository
): DependencyConfig {
  if (cfg.packageJson !== undefined || !folder) return cfg;
  const packageJson = repo.findDepPackageJson(key, folder);
  return packageJson ? { ...cfg, packageJson } : cfg;
}

// What `'auto'` stands for when semver reads the declared value; `'auto'` reads no project
// package.json. A protocol value (`workspace:*`) and '' stay 'auto': the installed version's `~`.
function withDeclaredRange(
  cfg: DependencyConfig,
  source: DependencySource | undefined
): DependencyConfig {
  const declared = source?.range.trim();
  if (cfg.requiredVersion !== 'auto' || !declared || !semver.validRange(declared)) return cfg;
  return { ...cfg, requiredVersion: declared };
}

// A checkout outside node_modules was not installed to fit the declared range, and a library's watch
// build stamps a version no release range admits. It stays 'auto': the `~` on its own version.
function isMisfitCheckout(
  range: string,
  packageJson: string,
  io: FileReaderPort,
  repo: PackageJsonRepository
): boolean {
  try {
    return (
      isOutsideNodeModules(io.realpath(path.dirname(packageJson))) &&
      !semver.satisfies(repo.readJson(packageJson)['version'] as string, range)
    );
  } catch {
    return false; // normalize names a file it cannot read, unless an external covers the package
  }
}

interface DeclaredDependencies {
  names: ReadonlySet<string>;
  files: readonly string[];
}

// Checked against the source, not the current set: a name an earlier call removed is no typo.
function assertNamesDeclared(
  steps: readonly Step[],
  packages: Packages,
  declared: DeclaredDependencies
): void {
  // A package placed in the result brings its own package.json, so any call may name it.
  const placed = [...packages]
    .filter(([, cfg]) => cfg.packageJson !== undefined)
    .map(([key]) => inferPackageFromSecondary(key));
  const known = [...declared.names, ...placed];
  for (const { verb, names } of steps) {
    // Skipping what is absent is fine, but a `*` is literal, so one that matches nothing is a mistake.
    const checked = verb === 'skip' ? names.filter(name => name.includes('*')) : names;
    const unknown = checked.filter(name =>
      verb === 'override' ? !known.includes(name) : !known.some(key => matchesAny(key, [name]))
    );
    assertDeclared(unknown, `.${verb}()`, declared);
  }
}

function assertDeclared(
  unknown: readonly string[],
  where: string,
  { files }: DeclaredDependencies
): void {
  if (unknown.length === 0) return;
  throw new Error(
    `${where} names ${quotedList(unknown)}, which the dependencies of ${files.join(', ')} do ` +
      "not declare. In .only, .skip and .patch, '@scope' covers every package of that scope and " +
      "a '*' is literal."
  );
}

/** @deprecated Removed: throws. Pass `fromPackageJson('package.json', cfg)` as `shared`. */
export function shareAll(..._removed: unknown[]): never {
  throw removedInV5('shareAll()', "shared: fromPackageJson('package.json', cfg)", 'shared');
}

/** @deprecated Removed: throws. Use `fromPackageJson('package.json', cfg).only([...]).override({...})`. */
export function share(..._removed: unknown[]): never {
  throw removedInV5(
    'share()',
    "shared: fromPackageJson('package.json', cfg).only([...]).override({...})",
    'share'
  );
}
