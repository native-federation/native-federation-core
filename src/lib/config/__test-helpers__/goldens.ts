import * as path from 'path';

export const GOLDENS = './__test-helpers__/discovery-goldens';

export const relativeTo = (root: string) => (p: string) =>
  path.relative(root, p).split(path.sep).join('/');

export function canonical(value: unknown): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map(k => [k, sortKeys((v as Record<string, unknown>)[k])])
    );
  };
  return JSON.stringify(sortKeys(value), null, 2) + '\n';
}
