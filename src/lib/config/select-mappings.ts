import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import type {
  MappingPackageConfig,
  NormalizedSharedMappingsConfig,
  SharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import { keyPrecedence } from './mapping-utils.js';
import { definedFields } from './select-packages.js';
import { readInstalled } from './share-utils.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { resolveModuleFile } from '../utils/module-file.js';
import { isCjsCandidate } from '../utils/package/esm-detection.js';
import { findOptimalExport, resolveExportsEntry } from '../utils/package/exports-resolver.js';
import { isModuleFile } from './match-mapping.js';
import {
  captureWildcard,
  isOutsideNodeModules,
  matchesName,
  matchesWildcard,
  parseWildcard,
  substituteWildcard,
  toPosix,
} from '../utils/path-patterns.js';

type Packages = SharedMappingsConfig['packages'];

const MAPPING_DEFAULTS = { singleton: true, strictVersion: true } as const;

interface MappingMatch<P> {
  key: string;
  path: string;
  packageKey: string;
  // The owning key, but for a `*` key, whose every match is a package of its own.
  packageName: string;
  package: P;
}

export type MappingLookup<P> = (specifier: string) => MappingMatch<P> | undefined;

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
  if (libPath.includes('*')) {
    // Only the folder before the star can be looked up on disk.
    const folder = path.dirname(libPath.slice(0, libPath.indexOf('*')) + '_');
    return path.join(toDiskCaseCore(io, folder), libPath.slice(folder.length));
  }
  const target = io.isDirectory(libPath) ? libPath : (resolveModuleFile(io, libPath) ?? libPath);
  return toDiskCaseCore(io, target);
}

export function moduleFileOf(
  io: FileReaderPort,
  workspaceRoot: string,
  entryPath: string
): string | null {
  const target = path.resolve(workspaceRoot, entryPath);
  const found = resolveModuleFile(io, target);
  // Source wins over the built file a package.json names, and `ui.js` over a folder `ui/` beside it.
  const own = found && (/\.[mc]?tsx?$/.test(found) || path.dirname(found) !== target);
  const file = own ? found : (namedModule(io, target) ?? found);
  if (!file || !isModuleFile(file)) return null;
  // By real path, since a workspace library may be linked into node_modules, and from the root,
  // which may lie below one itself.
  const fromRoot = path.relative(io.realpath(workspaceRoot), io.realpath(file));
  return isOutsideNodeModules(fromRoot) ? toDiskCaseCore(io, file) : null;
}

// Not the resolver of shared packages: that may answer CommonJS, which has no named exports here.
function namedModule(io: FileReaderPort, folder: string): string | null {
  const packageJson = path.join(folder, 'package.json');
  if (!io.isFile(packageJson)) return null;
  const pkg = readInstalled(createPackageJsonRepository(io), packageJson);
  const info = { entryPoint: '', packageName: '', version: '', esm: false };
  const exported = findOptimalExport(resolveExportsEntry(pkg.exports, '.'), info, 'browser');
  const entry = typeof exported === 'object' && exported.entryPoint;
  for (const name of [entry, pkg.browser, pkg.module, pkg.main]) {
    const file = typeof name === 'string' && resolveModuleFile(io, path.join(folder, name));
    if (!file || !isModuleFile(file)) continue;
    if (!isCjsCandidate({ entryPoint: file, readSource: () => io.readText(file) })) return file;
  }
  return null;
}

export const isExcluded = (specifier: string, pkg: MappingPackageConfig): boolean =>
  (pkg.secondaries?.exclude ?? []).some(pattern => matchesWildcard(specifier, pattern));

// Every published specifier comes from an entry, so the lookup always finds its package.
export function groupMappingPackages(
  mappings: ImportToPath,
  lookup: MappingLookup<MappingPackageConfig>,
  shareScope?: string
): NormalizedSharedMappingsConfig {
  const grouped: NormalizedSharedMappingsConfig = {};
  for (const [specifier, file] of Object.entries(mappings)) {
    const { packageName, package: pkg } = lookup(specifier)!;
    const { entries: _entries, secondaries: _secondaries, shareScope: own, ...cfg } = pkg;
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
        `${toPosix(path.relative(workspaceRoot, file))}. Import it by one name, and exclude any other ` +
        'the config publishes in `secondaries`.'
    );
  }
}
