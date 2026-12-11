import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import type {
  MappingPackageConfig,
  SharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { UnversionedMappingPackage } from './mapping-version.js';
import { keyPrecedence } from './mapping-utils.js';
import { definedFields } from './select-packages.js';
import { resolveModuleFile } from '../utils/module-file.js';
import { isModuleFile } from './match-mapping.js';
import {
  captureWildcard,
  matchesName,
  matchesWildcard,
  parseWildcard,
  substituteWildcard,
  toPosix,
} from '../utils/path-patterns.js';

type Packages = SharedMappingsConfig['packages'];

const MAPPING_DEFAULTS = { singleton: true, strictVersion: true } as const;

interface MappingMatch<P> {
  // The entry key that matched, `*` kept.
  key: string;
  // The entry's path with the match substituted for its `*`.
  path: string;
  packageKey: string;
  // The owning key, but for a `*` key, whose every match is a package of its own.
  packageName: string;
  package: P;
}

export type MappingLookup<P> = (specifier: string) => MappingMatch<P> | undefined;

// TypeScript's `paths` rule over the entries of every package, as one `paths` map split into
// packages; see docs/architecture/mapping-packages.md.
export function mappingEntryOf<P extends { entries: Record<string, string> }>(
  packages: Record<string, P>
): MappingLookup<P> {
  const entries = Object.entries(packages).flatMap(([packageKey, pkg]) =>
    Object.entries(pkg.entries).map(([key, entryPath]) => ({ key, entryPath, packageKey, pkg }))
  );
  const outranks = keyPrecedence(entries.map(entry => entry.key));
  return specifier => {
    let best: (typeof entries)[number] | undefined;
    for (const entry of entries) {
      const matches = entry.key.includes('*')
        ? matchesName(specifier, entry.key)
        : specifier === entry.key;
      if (matches && (best === undefined || outranks(entry.key, best.key))) best = entry;
    }
    if (best === undefined) return undefined;
    const captured = captureWildcard(specifier, parseWildcard(best.key)) ?? '';
    return {
      key: best.key,
      path: substituteWildcard(best.entryPath, captured),
      packageKey: best.packageKey,
      packageName: best.packageKey.includes('*') ? specifier : best.packageKey,
      package: best.pkg,
    };
  };
}

// Entry key -> its absolute path, in package order; the walk and the listing read mappings from it.
export function mappingTable(
  io: FileReaderPort,
  packages: Packages,
  workspaceRoot: string
): ImportToPath {
  return Object.fromEntries(
    Object.values(packages).flatMap(pkg =>
      Object.entries(pkg.entries).map(([key, entryPath]) => [
        key,
        resolveTarget(io, path.resolve(workspaceRoot, entryPath)),
      ])
    )
  );
}

// Only a target that names nothing on disk gets an extension: a folder stays a folder, so
// everything under it keeps counting as part of the mapping.
function resolveTarget(io: FileReaderPort, libPath: string): string {
  if (libPath.includes('*') || io.isDirectory(libPath)) return libPath;
  return resolveModuleFile(io, libPath) ?? libPath;
}

// The module an entry path names, as the walk and the listing both read it: a file, the file
// without its extension or a folder's index; a declaration names none.
export function moduleFileOf(
  io: FileReaderPort,
  workspaceRoot: string,
  entryPath: string
): string | null {
  const file = resolveModuleFile(io, path.resolve(workspaceRoot, entryPath));
  return file && isModuleFile(file) ? file : null;
}

export const isExcluded = (specifier: string, pkg: MappingPackageConfig): boolean =>
  (pkg.secondaries?.exclude ?? []).some(pattern => matchesWildcard(specifier, pattern));

// Every published specifier comes from an entry, so the lookup always finds its package.
export function groupMappingPackages(
  mappings: ImportToPath,
  lookup: MappingLookup<MappingPackageConfig>,
  shareScope?: string
): Record<string, UnversionedMappingPackage> {
  const grouped: Record<string, UnversionedMappingPackage> = {};
  for (const [specifier, file] of Object.entries(mappings)) {
    const { packageName, package: pkg } = lookup(specifier)!;
    const {
      entries: _entries,
      secondaries: _secondaries,
      build: _build,
      shareScope: own,
      ...cfg
    } = pkg;
    const scope = own || shareScope;
    const entry = (grouped[packageName] ??= {
      ...MAPPING_DEFAULTS,
      ...definedFields(cfg),
      ...(scope && { shareScope: scope }),
      entryPoints: {},
    });
    entry.entryPoints[specifier] = file;
  }
  return grouped;
}

// TypeScript treats one file as one module, so a remote importing both would evaluate it twice.
export function assertOneSpecifierPerFile(mappings: ImportToPath, workspaceRoot: string): void {
  const byFile = new Map<string, string[]>();
  for (const [specifier, file] of Object.entries(mappings)) {
    byFile.set(file, [...(byFile.get(file) ?? []), specifier]);
  }
  for (const [file, specifiers] of byFile) {
    if (specifiers.length < 2) continue;
    const names = specifiers.map(s => `'${s}'`);
    throw new Error(
      `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} ` +
        `${names.length === 2 ? 'both' : 'all'} map to ` +
        `${toPosix(path.relative(workspaceRoot, file))}; skip ${names.length === 2 ? 'one' : 'all but one'}.`
    );
  }
}
