// TypeScript loads in get(), not on import: ./config exports this helper.
import * as path from 'path';
import type { TsConfigMappingsBuilder } from '../domain/config/config-builders.contract.js';
import type { MappingPackageConfig } from '../domain/config/federation-config.contract.js';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { quotedList } from '../utils/format-list.js';
import { matchesName, toPosix } from '../utils/path-patterns.js';
import { removedInV5 } from '../config/migration-guide.js';
import {
  assertSkipNames,
  definedFields,
  matchesAny,
  patched,
  workspaceRootOf,
} from '../config/select-packages.js';

type BaseConfig = Omit<MappingPackageConfig, 'entries'>;
type Packages = Map<string, MappingPackageConfig>;

// A call as `.get` replays it; `names` are the ones the checks read.
interface Step {
  verb: 'only' | 'skip' | 'patch' | 'package';
  names: readonly string[];
  run(packages: Packages): Packages;
}

interface Source {
  io: FileReaderPort;
  from: string;
  base: BaseConfig;
}

/** One mapping package per `paths` key of this tsconfig (from the workspace root), with `base`. */
export const fromTsConfig = (from: string, base?: BaseConfig): TsConfigMappingsBuilder =>
  fromTsConfigCore(nodeIo, from, base);

export function fromTsConfigCore(
  io: FileReaderPort,
  from: string,
  base: BaseConfig = {}
): TsConfigMappingsBuilder {
  if (typeof from !== 'string') {
    throw new Error(
      'fromTsConfig() takes the tsconfig file first, relative to the workspace root, such as ' +
        "fromTsConfig('tsconfig.json', cfg)."
    );
  }
  assertNoEntries(base, 'The fromTsConfig() cfg');
  return chain({ io, from, base: definedFields(base) }, []);
}

// Every call returns a new builder, so two chains from one base never see each other's calls.
function chain(source: Source, steps: readonly Step[]): TsConfigMappingsBuilder {
  const add = (step: Step) => chain(source, [...steps, step]);
  const builder: TsConfigMappingsBuilder & { filter(): never } = {
    only: names =>
      add({
        verb: 'only',
        names,
        run: packages => new Map([...packages].filter(([key]) => matchesAny(key, names))),
      }),
    skip: names => {
      assertSkipNames(names);
      return add({
        verb: 'skip',
        names,
        run: packages => new Map([...packages].filter(([key]) => !matchesAny(key, names))),
      });
    },
    patch: (names, cfg) => {
      assertNoEntries(cfg, '.patch()');
      return add({
        verb: 'patch',
        names,
        run: packages =>
          new Map(
            [...packages].map(([key, pkg]) => [
              key,
              matchesAny(key, names) ? patched(pkg, cfg) : pkg,
            ])
          ),
      });
    },
    package: (name, cfg = {}) => {
      assertPackageName(name);
      assertNoEntries(cfg, '.package()');
      return add({
        verb: 'package',
        names: [name],
        run: packages => regrouped(packages, name, patched(source.base, cfg)),
      });
    },
    filter: () => {
      throw removedInV5(
        'mappingsFromWorkspace().filter()',
        "fromTsConfig('tsconfig.json').only([...])",
        'filter'
      );
    },
    get: async context => ({ packages: Object.fromEntries(await read(source, steps, context)) }),
  };
  return builder;
}

// Earlier configs of the moved entries are dropped: the package starts from the base (F14-5).
function regrouped(packages: Packages, name: string, cfg: BaseConfig): Packages {
  const moved: Record<string, string> = {};
  const rest: Packages = new Map();
  for (const [key, pkg] of packages) {
    const kept = Object.entries(pkg.entries).filter(([entry, target]) => {
      if (!matchesAny(entry, [name])) return true;
      moved[entry] = target;
      return false;
    });
    if (kept.length > 0) rest.set(key, { ...pkg, entries: Object.fromEntries(kept) });
  }
  if (Object.keys(moved).length > 0) rest.set(name, { ...cfg, entries: moved });
  return rest;
}

async function read(
  { io, from, base }: Source,
  steps: readonly Step[],
  context: { workspaceRoot: string } | undefined
): Promise<Packages> {
  const workspaceRoot = workspaceRootOf(context, 'fromTsConfig');
  const { readAliases } = await import('./tsconfig.js');
  const file = path.resolve(workspaceRoot, from);
  if (!io.isFile(file)) {
    throw new Error(
      `fromTsConfig('${from}') reads ${file}, which does not exist; name the tsconfig relative to ` +
        `the workspace root (${workspaceRoot}).`
    );
  }

  const seeded: Packages = new Map();
  for (const [key, targets] of Object.entries(readAliases(io, file))) {
    if (!targets[0]) continue;
    const target = toPosix(path.relative(workspaceRoot, targets[0]));
    seeded.set(key, { ...base, entries: { [key]: target } });
  }
  if (seeded.size === 0)
    logger.warn(`${file} has no paths, so fromTsConfig('${from}') shares no mapping.`);

  const packages = steps.reduce((state, step) => {
    assertOutsidePackages(step, state, from);
    return step.run(state);
  }, seeded);
  assertNamesKnown(steps, seeded, { from, file });
  return packages;
}

// A name is a package key: one inside a package, or that a `*` entry yields, names part of a unit
// that is published whole.
function assertOutsidePackages(step: Step, packages: Packages, from: string): void {
  for (const name of step.names) {
    if (covered(step, name, packages)) continue;
    const owner = ownerOf(name, packages);
    if (owner === undefined) continue;
    const call = `fromTsConfig('${from}').${step.verb}() names '${name}'`;
    // `.package` covers members, so its owner is always a `*` key.
    throw new Error(
      step.verb === 'package'
        ? `${call}, which the paths key '${owner}' already makes a package of its own. ` +
            `.package() groups several paths keys into one package. To configure '${name}' on ` +
            `its own, give it a paths key of its own in ${from}.`
        : `${call}, which is inside mapping package '${owner}'. Give the library a paths key of ` +
            `its own, or name '${owner}'. To leave it out: .patch(['${owner}'], ` +
            `{ secondaries: { exclude: ['${name}', '${name}/*'] } }).`
    );
  }
}

// `.package` takes the entries at or under its name, every other verb the package keys.
const covered = (step: Pick<Step, 'verb'>, name: string, packages: Packages): boolean =>
  step.verb === 'package'
    ? [...packages.values()].some(pkg => Object.keys(pkg.entries).some(e => matchesAny(e, [name])))
    : [...packages.keys()].some(key => matchesAny(key, [name]));

// A member's package, else the package of a `*` entry that yields the name. A name with a `*` is
// never a specifier, so no `*` entry yields it.
function ownerOf(name: string, packages: Packages): string | undefined {
  const entries = [...packages].flatMap(([key, pkg]) =>
    Object.keys(pkg.entries).map(entry => ({ key, entry }))
  );
  return (
    entries.find(({ entry }) => matchesAny(entry, [name])) ??
    entries.find(
      ({ entry }) => !name.includes('*') && entry.includes('*') && matchesName(name, entry)
    )
  )?.key;
}

// Checked against the paths keys, not the current set: a name an earlier call removed is no typo.
function assertNamesKnown(
  steps: readonly Step[],
  seeded: Packages,
  { from, file }: { from: string; file: string }
): void {
  for (const { verb, names } of steps) {
    if (verb === 'skip') continue;
    const unknown = names.filter(
      name => !covered({ verb }, name, seeded) && ownerOf(name, seeded) === undefined
    );
    if (unknown.length === 0) continue;
    throw new Error(
      `fromTsConfig('${from}').${verb}() names ${quotedList(unknown)}, which no paths key in ` +
        `${file} yields. Fix the name, or add a paths key for it; a name covers the keys under ` +
        "it at '/', and a '*' in it is literal."
    );
  }
}

function assertNoEntries(cfg: object, where: string): void {
  if (!Object.hasOwn(cfg, 'entries')) return;
  throw new Error(
    `${where} sets entries, which fromTsConfig() reads from the tsconfig paths. To list them ` +
      'yourself, write sharedMappings: { packages } by hand.'
  );
}

function assertPackageName(name: string): void {
  const segments = name.split('/');
  const tooShallow = name.startsWith('@') && segments.length < 2;
  if (name.includes('*') || segments.includes('') || tooShallow) {
    throw new Error(
      `fromTsConfig(...).package('${name}') does not name a package: name 'package' or ` +
        `'@company/package', optionally with subpaths ('@company/package/ui'), without a wildcard.` +
        (tooShallow
          ? ' .package() groups the paths keys at or under one package name, not libraries that ' +
            'only share a scope; without this call each of those is a package of its own.'
          : '')
    );
  }
}

/** @deprecated Removed: throws. Pass `fromTsConfig('tsconfig.json', cfg)` as `sharedMappings`. */
export function mappingsFromWorkspace(..._removed: unknown[]): never {
  throw removedInV5(
    'mappingsFromWorkspace()',
    "fromTsConfig('tsconfig.json', cfg)",
    'shared-mappings'
  );
}
