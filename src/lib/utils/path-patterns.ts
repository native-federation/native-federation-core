export const toPosix = (p: string): string => p.replace(/\\/g, '/');

/** True when `file` is `dir` itself or lives under it; either separator will do. */
export function isUnderDir(file: string, dir: string): boolean {
  const f = toPosix(file);
  const d = toPosix(dir).replace(/\/+$/, '');
  return f === d || f.startsWith(d + '/');
}

export const isUnderAnyDir = (file: string, dirs: readonly string[]): boolean =>
  dirs.some(d => isUnderDir(file, d));

export interface WildcardPattern {
  prefix: string;
  suffix: string;
  hasWildcard: boolean;
}

export function parseWildcard(pattern: string): WildcardPattern {
  const i = pattern.indexOf('*');
  if (i === -1) return { prefix: pattern, suffix: '', hasWildcard: false };
  return { prefix: pattern.slice(0, i), suffix: pattern.slice(i + 1), hasWildcard: true };
}

// Exact without a '*'; each '*' matches any characters. No RegExp: many stars make it backtrack.
export function matchesWildcard(value: string, pattern: string): boolean {
  const [first = '', ...middle] = pattern.split('*');
  const last = middle.pop();
  if (last === undefined) return value === pattern;
  if (!value.startsWith(first) || !value.endsWith(last)) return false;
  let end = first.length;
  for (const text of middle) {
    const at = value.indexOf(text, end);
    if (at === -1) return false;
    end = at + text.length;
  }
  return end + last.length <= value.length;
}

export const matchesAnyWildcard = (value: string, patterns: readonly string[] = []): boolean =>
  patterns.some(pattern => matchesWildcard(value, pattern));

/**
 * Core's reading of a name in `bareImports` or `externals`, on the unresolved specifier: a name
 * also covers its subpaths, and the one '*' matches only where prefix and suffix do not overlap.
 */
export function matchesName(specifier: string, pattern: string): boolean {
  const { prefix, suffix, hasWildcard } = parseWildcard(pattern);
  if (!hasWildcard) return specifier === pattern || specifier.startsWith(pattern + '/');
  return (
    specifier.length >= prefix.length + suffix.length &&
    specifier.startsWith(prefix) &&
    specifier.endsWith(suffix)
  );
}

export function captureWildcard(value: string, pattern: WildcardPattern): string | null {
  const { prefix, suffix, hasWildcard } = pattern;
  if (!hasWildcard) return value === prefix ? '' : null;
  if (!value.startsWith(prefix)) return null;
  if (suffix && !value.endsWith(suffix)) return null;
  return suffix
    ? value.slice(prefix.length, value.length - suffix.length)
    : value.slice(prefix.length);
}

export function substituteWildcard(template: string, captured: string): string {
  return template.replace('*', captured);
}

// Matches more than the pattern, so callers re-check. `**` is a globstar only as a segment of its
// own: `libs/ui-**` would miss everything one level down, so the prefix is cut to its directory.
export function toGlobPattern({ prefix, suffix }: WildcardPattern): string {
  return prefix.slice(0, prefix.lastIndexOf('/') + 1) + '**/*' + suffix;
}

// A dev checkout rather than an installed package; a symlink cannot tell, since pnpm links installs
// too. By segment, so a checkout under `node_modules_backup` counts.
export const isOutsideNodeModules = (dir: string): boolean =>
  !toPosix(dir).split('/').includes('node_modules');
