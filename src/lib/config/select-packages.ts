import type {
  DependencyConfig,
  PackagesOp,
  RecordedPackages,
} from '../domain/config/dependency-config.contract.js';
import { matchesName, toPosix } from '../utils/path-patterns.js';
import { quotedList } from '../utils/format-list.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import { removedInV5 } from './migration-guide.js';
import { subpathOf } from './discovery/published-packages.js';
import { isPlainObject } from './package-secondaries.js';

// They load before the import map, so sharing one breaks the page; an `.override` may still add one.
export const RUNTIME_PACKAGES = [
  'es-module-shims',
  '@softarc/native-federation-orchestrator',
  '@softarc/native-federation-runtime',
  'vanilla-native-federation',
];

export type SelectedPackages = Map<string, DependencyConfig>;

// Every input form starts here: the builder's base cfg, an `.override` and a hand-written key.
export const PACKAGE_DEFAULTS = {
  singleton: true,
  strictVersion: true,
  requiredVersion: 'auto',
} satisfies DependencyConfig;

// A field set to `undefined` is unset, so it keeps the default or what an earlier call set.
const definedFields = <T extends object>(cfg: T): Partial<T> =>
  Object.fromEntries(Object.entries(cfg).filter(([, value]) => value !== undefined)) as Partial<T>;

export const withPackageDefaults = (cfg: DependencyConfig): DependencyConfig => ({
  ...PACKAGE_DEFAULTS,
  ...definedFields(cfg),
});

// The dependencies the source package.json files declare, before any call removed one.
export interface DeclaredDependencies {
  names: ReadonlySet<string>;
  files: readonly string[];
}

// Each call works on what the calls before it left, so the order they are written in decides.
export function selectPackages(
  { base, ops }: RecordedPackages,
  declared: DeclaredDependencies
): SelectedPackages {
  const cfg = withPackageDefaults(base);
  const initial: SelectedPackages = new Map(
    [...declared.names].filter(name => !matchesAny(name, RUNTIME_PACKAGES)).map(name => [name, cfg])
  );
  const selected = ops.reduce(apply, initial);
  for (const op of ops) {
    const names = op.kind === 'override' ? Object.keys(op.packages) : op.names;
    assertWholePackages(names, `.${op.kind}()`, op.kind === 'skip' ? 'exclude' : 'include');
  }
  // A package placed in the result brings its own package.json, so any call may name it.
  const known = { ...declared, names: new Set([...declared.names, ...placedIn(selected)]) };
  for (const op of ops) assertNamesDeclared(op, known);
  return selected;
}

const placedIn = (selected: SelectedPackages) =>
  [...selected]
    .filter(([, cfg]) => cfg.packageJson !== undefined)
    .map(([key]) => inferPackageFromSecondary(key));

// A call and a key name whole packages; their entry points are each package's secondaries.
export function assertWholePackages(
  names: readonly string[],
  where: string,
  field: 'include' | 'exclude' = 'include'
): void {
  const name = names.map(toPosix).find(name => name !== inferPackageFromSecondary(name));
  if (name === undefined) return;
  throw removedInV5(
    `A subpath in ${where} ('${name}')`,
    `secondaries: { ${field}: ['${subpathOf(name)}'] } on '${inferPackageFromSecondary(name)}'`,
    'secondaries'
  );
}

export function assertSkipNames(names: readonly unknown[], where: string, form: string): void {
  if (names.every(name => typeof name === 'string')) return;
  throw removedInV5(`A RegExp or function in ${where}`, `the names to skip: ${form}`, 'skip-list');
}

// Checked against the source, not the current set: a name an earlier call removed is no typo.
function assertNamesDeclared(op: PackagesOp, declared: DeclaredDependencies): void {
  switch (op.kind) {
    case 'only':
    case 'patch':
      return assertDeclared(
        op.names.filter(name => !coversDeclared(name, declared.names)),
        `.${op.kind}()`,
        declared
      );
    case 'override':
      return assertDeclared(
        Object.entries(op.packages)
          .filter(([name, cfg]) => !placesOrDeclares(name, cfg, declared.names))
          .map(([name]) => name),
        '.override()',
        declared
      );
    default:
      return;
  }
}

const coversDeclared = (pattern: string, names: ReadonlySet<string>) =>
  [...names].some(name => matchesName(name, pattern));

// A package placed with `packageJson` brings its own package.json, so it needs no declaration.
export const placesOrDeclares = (key: string, cfg: DependencyConfig, names: ReadonlySet<string>) =>
  cfg.packageJson !== undefined || names.has(inferPackageFromSecondary(key));

export function assertDeclared(
  unknown: readonly string[],
  where: string,
  { files }: DeclaredDependencies
): void {
  if (unknown.length === 0) return;
  throw new Error(
    `${where} names ${quotedList(unknown)}, which the dependencies of ${files.join(', ')} do not declare. ` +
      `Add ${unknown.length === 1 ? 'it' : 'them'} to those dependencies, or fix the name.`
  );
}

// Only `secondaries` merges deeply: `prune` and `glob` replace, `include` and `exclude` union.
function patched(entry: DependencyConfig, cfg: Partial<DependencyConfig>): DependencyConfig {
  const result = { ...entry, ...definedFields(cfg) };
  // Anything else replaces, so the check on the final value sees what was written.
  if (!isPlainObject(entry.secondaries) || !isPlainObject(cfg.secondaries)) return result;
  const union = (field: 'include' | 'exclude') => {
    const [before, after] = [entry.secondaries?.[field], cfg.secondaries?.[field]];
    return Array.isArray(before) && Array.isArray(after)
      ? [...new Set([...before, ...after])]
      : (after ?? before);
  };
  return {
    ...result,
    secondaries: {
      ...entry.secondaries,
      ...definedFields(cfg.secondaries),
      include: union('include'),
      exclude: union('exclude'),
    },
  };
}

const matchesAny = (name: string, patterns: readonly string[]) =>
  patterns.some(pattern => matchesName(name, pattern));

function apply(selected: SelectedPackages, op: PackagesOp): SelectedPackages {
  switch (op.kind) {
    case 'only':
      return new Map([...selected].filter(([name]) => matchesAny(name, op.names)));
    case 'skip':
      return new Map([...selected].filter(([name]) => !matchesAny(name, op.names)));
    case 'patch':
      return new Map(
        [...selected].map(([name, entry]) => [
          name,
          matchesAny(name, op.names) ? patched(entry, op.cfg) : entry,
        ])
      );
    case 'override': {
      // Moved to the end, where 4.x listed every override.
      const keys = Object.keys(op.packages);
      return new Map([
        ...[...selected].filter(([name]) => !keys.includes(name)),
        ...Object.entries(op.packages).map(
          ([name, cfg]) => [name, withPackageDefaults(cfg)] as const
        ),
      ]);
    }
    default:
      throw new Error(
        `shared.packages records a call this core does not know, ` +
          `'${String((op as { kind?: unknown }).kind)}'. Another core copy behind ` +
          `@softarc/native-federation/config is the likely cause.`
      );
  }
}
