import type {
  DependencyConfig,
  PackagesOp,
  RecordedPackages,
} from '../domain/config/dependency-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';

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
  const selected: SelectedPackages = new Map();
  for (const name of declared.names) {
    if (!matchesAny(name, RUNTIME_PACKAGES)) selected.set(name, cfg);
  }
  // A placed package brings its own package.json, so any call may name it.
  const known = { ...declared, names: new Set([...declared.names, ...placedNames(ops)]) };
  for (const op of ops) {
    assertNamesDeclared(op, known);
    apply(selected, op);
  }
  return selected;
}

const placedNames = (ops: readonly PackagesOp[]) =>
  ops.flatMap(op =>
    op.kind === 'override'
      ? Object.entries(op.packages)
          .filter(([, cfg]) => cfg.packageJson !== undefined)
          .map(([key]) => inferPackageFromSecondary(key))
      : []
  );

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
        Object.keys(op.packages).filter(
          name => !declared.names.has(inferPackageFromSecondary(name))
        ),
        '.override()',
        declared
      );
    default:
      return;
  }
}

// A subpath name matches through its package.
const coversDeclared = (pattern: string, names: ReadonlySet<string>) =>
  names.has(inferPackageFromSecondary(pattern)) ||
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
  const names = unknown.map(name => `'${name}'`).join(', ');
  throw new Error(
    `${where} names ${names}, which the dependencies of ${files.join(', ')} do not declare. ` +
      `Add ${unknown.length === 1 ? 'it' : 'them'} to the dependencies of a projectPath ` +
      'package.json, or fix the name.'
  );
}

const matchesAny = (name: string, patterns: readonly string[]) =>
  patterns.some(pattern => matchesName(name, pattern));

function apply(selected: SelectedPackages, op: PackagesOp): void {
  switch (op.kind) {
    case 'only':
      for (const name of [...selected.keys()]) {
        if (!matchesAny(name, op.names)) selected.delete(name);
      }
      return;
    case 'skip':
      for (const name of [...selected.keys()]) {
        if (matchesAny(name, op.names)) selected.delete(name);
      }
      return;
    case 'patch':
      for (const [name, entry] of selected) {
        if (matchesAny(name, op.names)) {
          selected.set(name, { ...entry, ...definedFields(op.cfg) });
        }
      }
      return;
    case 'override':
      // Moved to the end, where 4.x listed every override.
      for (const [name, cfg] of Object.entries(op.packages)) {
        selected.delete(name);
        selected.set(name, withPackageDefaults(cfg));
      }
      return;
    default:
      throw new Error(
        `shared.packages records a call this core does not know, ` +
          `'${String((op as { kind?: unknown }).kind)}'. Another core copy behind ` +
          `@softarc/native-federation/config is the likely cause.`
      );
  }
}
