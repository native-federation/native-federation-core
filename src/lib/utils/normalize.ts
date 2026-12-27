import type { NormalizedSharedPackage } from '../domain/config/dependency-config.contract.js';
import type { NormalizedMappingPackage } from '../domain/config/federation-config.contract.js';
import { toPosix } from './path-patterns.js';

export function normalize(path: string, trailingSlash?: boolean): string {
  let cand = toPosix(path);

  if (typeof trailingSlash === 'undefined') {
    return cand;
  }

  while (cand.endsWith('/')) {
    cand = cand.substring(0, cand.length - 1);
  }

  if (trailingSlash) {
    return cand + '/';
  }

  return cand;
}

export function normalizePackageName(fileName: string) {
  const sanitized = fileName.replace(/[^A-Za-z0-9]/g, '_');
  return sanitized.startsWith('_') ? sanitized.slice(1) : sanitized;
}

export function inferPackageFromSecondary(secondary: string): string {
  const parts = secondary.split('/');
  if (secondary.startsWith('@') && parts.length >= 2) {
    return parts[0] + '/' + parts[1];
  }
  return parts[0]!;
}

// '.' for the package itself, else the path under it without './'.
export function subpathOf(specifier: string): string {
  const pkg = inferPackageFromSecondary(specifier);
  return specifier === pkg ? '.' : specifier.slice(pkg.length + 1);
}

// Lowercased: names differing only in case would share one cache folder on a case-insensitive disk.
const bundleSegment = (name: string): string => normalizePackageName(name).toLowerCase();

// 32-bit FNV-1a as 8 lowercase hex: stable across machines, and it needs no IoPort or crypto.
export function nameHash(name: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(name)) {
    hash = Math.imul(hash ^ byte, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// Published in `chunks`, so a rename breaks runtimes.
export const EXPOSED_BUNDLE = 'exposed';

// The segment is for reading; the hash of the bundle's identity keeps every other bundle apart,
// names that fold alike and the platforms included. JSON-encoded, so a pool label cannot spell
// another identity; a segment never holds '-', so the suffix cannot be spelled by a longer name.
const bundleNameOf = (segment: string, identity: readonly string[]): string =>
  `${bundleSegment(segment)}-${nameHash(JSON.stringify(identity))}`;

const packageBundleOf = (platform: 'browser' | 'node', name: string): string =>
  bundleNameOf(name, [platform, name]);

const poolBundleOf = (platform: 'browser' | 'node', label: string): string =>
  bundleNameOf(label, [platform, 'pool', label]);

export function mappingBundleOf(
  name: string,
  { build, pool = '' }: Pick<NormalizedMappingPackage, 'build' | 'pool'> = {}
): string {
  if (build === 'all') return bundleNameOf('mappings', ['mappings']);
  return build === 'pool'
    ? bundleNameOf(pool, ['mapping', 'pool', pool])
    : bundleNameOf(name, ['mapping', name]);
}

export function sharedBundleOf(
  name: string,
  pkg: Pick<NormalizedSharedPackage, 'build' | 'pool'>,
  platform: 'browser' | 'node'
): string {
  return pkg.build === 'pool'
    ? poolBundleOf(platform, pkg.pool ?? '')
    : packageBundleOf(platform, name);
}
