import * as path from 'path';
import type { ExportEntry, PackageInfo } from '../../domain/utils/package-json.contract.js';

// see docs/architecture/package-resolution.md#conditions
const PLATFORM_CONDITIONS = {
  browser: new Set(['browser', 'import', 'module', 'default']),
  node: new Set(['node', 'import', 'module', 'default']),
};
const ES_YEAR = /^es(20\d\d|next)$/;

const accepts = (platform: 'browser' | 'node', condition: string): boolean =>
  PLATFORM_CONDITIONS[platform].has(condition) || ES_YEAR.test(condition);

const marksEsm = (condition: string): true | undefined =>
  condition === 'import' || condition === 'module' || ES_YEAR.test(condition) || undefined;

export const NOT_EXPORTED = 'not-exported';
export type NotExported = typeof NOT_EXPORTED;

export function replaceGlob(target: ExportEntry, replacement: string): ExportEntry {
  if (typeof target === 'string') return target.split('*').join(replacement);
  if (target === null || typeof target !== 'object') return target;
  if (Array.isArray(target)) return target.map(t => replaceGlob(t, replacement));
  return Object.entries(target).reduce(
    (a, [k, v]) => ({
      ...a,
      [k]: replaceGlob(v!, replacement),
    }),
    {} as Omit<ExportEntry, string>
  );
}

// see docs/architecture/package-resolution.md#target-selection
export function findOptimalExport(
  target: ExportEntry,
  info: PackageInfo,
  platform: 'browser' | 'node',
  isESM: boolean | undefined = undefined
): PackageInfo | NotExported | undefined {
  if (typeof target === 'string') {
    if (!isValidTarget(target)) return NOT_EXPORTED;
    return {
      ...info,
      entryPoint: path.join(info.entryPoint, target),
      esm: isESM ?? info.esm,
    };
  }
  if (target === null) return NOT_EXPORTED;
  if (target === undefined) return undefined;
  if (typeof target !== 'object') return NOT_EXPORTED;
  if (Array.isArray(target)) {
    for (const candidate of target) {
      const result = findOptimalExport(candidate, info, platform, isESM);
      if (result !== undefined && result !== NOT_EXPORTED) return result;
    }
    return NOT_EXPORTED;
  }

  for (const [condition, value] of Object.entries(target)) {
    if (!accepts(platform, condition)) continue;
    const result = findOptimalExport(value, info, platform, isESM ?? marksEsm(condition));
    if (result !== undefined) return result;
  }
  return undefined;
}

function isValidTarget(target: string): boolean {
  return (
    target.startsWith('./') &&
    !target
      .slice(2)
      .split(/[\\/]/)
      .some(
        segment => segment === '.' || segment === '..' || segment.toLowerCase() === 'node_modules'
      )
  );
}

// see docs/architecture/package-resolution.md#key-matching
export function resolveExportsEntry(exports: ExportEntry, relSecondaryPath: string): ExportEntry {
  if (!exports) return undefined;
  if (typeof exports === 'string' || Array.isArray(exports) || !hasSubpathKeys(exports)) {
    exports = { '.': exports };
  }
  return matchKey(exports, relSecondaryPath);
}

/** The target a map of `exports` or `imports` keys gives a name, its `*` filled in. */
export function matchKey(map: Record<string, ExportEntry>, name: string): ExportEntry {
  if (name in map) return map[name];

  let bestKey: string | undefined;
  for (const key of Object.keys(map)) {
    if (!matchesPattern(key, name)) continue;
    if (bestKey && outranks(bestKey, key)) continue;
    bestKey = key;
  }
  if (!bestKey) return undefined;

  const star = bestKey.indexOf('*');
  const suffixLength = bestKey.length - star - 1;
  return replaceGlob(map[bestKey], name.slice(star, name.length - suffixLength));
}

// Node refuses a subpath an `exports` map leaves out, whatever files the folder holds.
export const leavesOut = (exports: ExportEntry, subpath: string): boolean =>
  !!exports && resolveExportsEntry(exports, `./${subpath}`) === undefined;

function hasSubpathKeys(exports: object): boolean {
  return Object.keys(exports).some(key => key.startsWith('.'));
}

// The matched part is never empty, hence the length check.
function matchesPattern(key: string, subpath: string): boolean {
  const star = key.indexOf('*');
  if (star < 0 || star !== key.lastIndexOf('*')) return false;
  return (
    subpath.length >= key.length &&
    subpath.startsWith(key.slice(0, star)) &&
    subpath.endsWith(key.slice(star + 1))
  );
}

function outranks(a: string, b: string): boolean {
  return (a.indexOf('*') - b.indexOf('*') || a.length - b.length) >= 0;
}
