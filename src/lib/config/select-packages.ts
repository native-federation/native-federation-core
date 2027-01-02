import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import type { AliasMap } from '../domain/core/analyzer.contract.js';
import { toPosix } from '../utils/path-patterns.js';
import { inferPackageFromSecondary, subpathOf } from '../utils/normalize.js';
import { removedInV5 } from './migration-guide.js';
import { isPlainObject, kindOf } from './package-secondaries.js';

// Core passes more than the public type of `get` promises.
export interface BuilderContext {
  workspaceRoot: string;
  readAliases?: (tsConfig: string) => Promise<AliasMap>;
}

export const PACKAGE_DEFAULTS = {
  singleton: true,
  strictVersion: true,
  requiredVersion: 'auto',
  build: 'package',
} satisfies DependencyConfig;

export const definedFields = <T extends object>(cfg: T): Partial<T> =>
  Object.fromEntries(Object.entries(cfg).filter(([, value]) => value !== undefined)) as Partial<T>;

export const withPackageDefaults = (cfg: DependencyConfig): DependencyConfig => ({
  ...PACKAGE_DEFAULTS,
  ...definedFields(cfg),
});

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

export function assertSkipNames(names: readonly unknown[]): void {
  if (names.every(name => typeof name === 'string')) return;
  throw removedInV5(
    'A RegExp or function in .skip()',
    "the names to skip: .skip(['name'])",
    'skip-list'
  );
}

// Skipping what is absent is fine, but a `*` is literal, so one that matches nothing is a mistake.
export const namesToCheck = ({ verb, names }: { verb: string; names: readonly string[] }) =>
  verb === 'skip' ? names.filter(name => name.includes('*')) : names;

export function patched<T extends Pick<DependencyConfig, 'secondaries'>>(
  entry: T,
  cfg: Partial<T>
): T {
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
    secondaries: definedFields({
      ...entry.secondaries,
      ...definedFields(cfg.secondaries),
      include: union('include'),
      exclude: union('exclude'),
    }),
  };
}

export const isBareScope = (name: string) => name.startsWith('@') && !name.includes('/');

export const isPackageName = (name: string) =>
  !name.includes('*') && !name.split('/').includes('') && !isBareScope(name);

// Names are keys, not patterns: a `*` in one is literal text.
export const matchesAny = (key: string, names: readonly string[]) =>
  names.some(name => key === name || key.startsWith(name + '/'));

export function workspaceRootOf(
  context: { workspaceRoot: string } | undefined,
  helper: string
): string {
  if (typeof context?.workspaceRoot === 'string') return context.workspaceRoot;
  throw new Error(
    `${helper}(...).get() takes { workspaceRoot }. In a federation config, leave .get() out; core ` +
      'calls it.'
  );
}

// Anything with a `get` function is taken for a builder, a Map too.
export async function readBuilder<T>(
  field: T | ConfigBuilder<T> | undefined,
  context: BuilderContext,
  name: string,
  takes: string
): Promise<T | undefined> {
  const builder = field as Partial<ConfigBuilder<T>> | undefined;
  if (typeof builder?.get !== 'function') return field as T | undefined;
  const value = await builder.get(context);
  if (value === undefined || value === null) {
    throw new Error(
      `'${name}' is ${kindOf(field)} whose get() resolved to ${value}; '${name}' takes ${takes}.`
    );
  }
  return value;
}
