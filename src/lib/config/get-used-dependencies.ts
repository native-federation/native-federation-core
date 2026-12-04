import { resolveInstalledPackageInfo } from '../utils/package/entry-point-resolver.js';
import { NOT_EXPORTED } from '../utils/package/exports-resolver.js';
import { normalize } from '../utils/normalize.js';
import {
  type PackageInfo,
  type PackageJsonRepository,
} from '../domain/utils/package-json.contract.js';
import { type FileReaderPort } from '../domain/utils/io-port.contract.js';
import { type ImportToPath, type PathToImport } from '../domain/utils/mapped-path.contract.js';
import { type UsedDependencies } from '../domain/utils/used-dependencies.contract.js';
import { type ExposeEntry } from '../domain/config/federation-config.contract.js';
import { isSharedMapping, matchMapping, matchMappingKey } from './match-mapping.js';
import { keyPrecedence, mappingCollector } from './mapping-utils.js';
import { parseWildcard } from '../utils/path-patterns.js';
import { isNonBarrelImport } from './validate-mappings.js';
import { logger } from '../utils/logger.js';
import { resolveModuleFile } from '../utils/module-file.js';
import * as path from 'path';
import type { ModuleNavigator, ResolveScope } from '../domain/core/providers.contract.js';
import { packagesOf, walkImports, type WalkedImports } from './discovery/walk-imports.js';
import { isBare } from '../utils/bare-specifier.js';

export interface UsedDependenciesDeps {
  io: FileReaderPort;
  repo: PackageJsonRepository;
  navigator: ModuleNavigator;
}

type UsedDependenciesConfig = {
  name?: string;
  exposes?: Record<string, ExposeEntry>;
  sharedMappings: ImportToPath;
  shared?: Record<string, { platform: 'browser' | 'node' }>;
  platform?: 'browser' | 'node';
};

export function getUsedDependenciesFactoryCore(
  deps: UsedDependenciesDeps,
  workspaceRoot: string,
  fallbackEntryPoints?: string[]
): (config: UsedDependenciesConfig) => UsedDependencies {
  return config => {
    let entryPoints: string[] | undefined = Object.values(config.exposes ?? {}).map(e => e.file);
    if (entryPoints.length < 1) entryPoints = fallbackEntryPoints;

    if (!entryPoints || entryPoints.length < 1)
      throw new Error(
        '[removeUnusedDeps] native-federation is missing an entryPoint! You can set it using the Federation options or by setting an exposed module in the Federation config file.'
      );
    const entryFiles = entryPoints.map(entryPoint =>
      resolveEntryPoint(deps.io, workspaceRoot, entryPoint)
    );

    const workspace = walkImports(deps.io, deps.navigator, entryFiles, {
      aliases: deps.navigator.aliases(),
    });

    return {
      external: addTransientDeps(
        new Set(packagesOf(workspace)),
        workspaceRoot,
        deps,
        config.shared ?? {},
        config.platform ?? 'browser'
      ),
      ...resolveUsedMappings(workspace, workspaceRoot, config.sharedMappings),
    };
  };
}

// The analysis needs an existing file, while the bundler also accepts an extensionless path or
// a folder.
function resolveEntryPoint(io: FileReaderPort, workspaceRoot: string, entryPoint: string): string {
  const absolute = path.resolve(workspaceRoot, entryPoint);
  const resolved = resolveModuleFile(io, absolute);
  if (!resolved) {
    throw new Error(
      `[removeUnusedDeps] Entry point '${entryPoint}' does not exist: no file, no file with a ` +
        `module extension and no folder with an index file at ${absolute}.`
    );
  }
  return resolved;
}

interface PendingPackage {
  name: string;
  importer?: string;
}

function addTransientDeps(
  packages: Set<string>,
  workspaceRoot: string,
  deps: UsedDependenciesDeps,
  shared: Record<string, { platform: 'browser' | 'node' }>,
  configPlatform: 'browser' | 'node'
) {
  const packagesAndPeers = new Set<string>(packages);
  const scanned = new Set<string>();
  const stack: PendingPackage[] = [...packages].map(name => ({ name }));

  const packageScope: ResolveScope = { aliases: {} };
  while (stack.length > 0) {
    const { name, importer } = stack.pop()!;

    // see docs/architecture/package-resolution.md#which-install-the-unused-dependency-scan-reads
    const sharedConfig = shared[name];
    const found = findInstalledPackage(
      name,
      sharedConfig ? undefined : importer,
      workspaceRoot,
      sharedConfig?.platform ?? configPlatform,
      deps
    );
    if (!found) continue;

    const entryFile = resolveModuleFile(deps.io, found.info.entryPoint);
    if (!entryFile) continue;
    const entryPoint = deps.io.realpath(entryFile);
    if (scanned.has(entryPoint)) continue;
    scanned.add(entryPoint);

    const packageFiles = walkImports(deps.io, deps.navigator, [entryFile], packageScope);
    for (const peerDep of packagesOf(packageFiles)) {
      packagesAndPeers.add(peerDep);
      stack.push({ name: peerDep, importer: found.directory });
    }
  }
  return packagesAndPeers;
}

function findInstalledPackage(
  name: string,
  importer: string | undefined,
  workspaceRoot: string,
  platform: 'browser' | 'node',
  deps: UsedDependenciesDeps
): { info: PackageInfo; directory: string } | null {
  const root = normalize(workspaceRoot, true);
  for (const from of importer ? [importer, root] : [root]) {
    const pkgJsonPath = deps.repo.findDepPackageJson(name, from);
    if (!pkgJsonPath) continue;
    const info = resolveInstalledPackageInfo(deps.repo, name, pkgJsonPath, platform);
    // The first install the importer sees decides, also when it resolves nothing.
    if (!info || info === NOT_EXPORTED) return null;
    return { info, directory: deps.io.realpath(path.dirname(pkgJsonPath)) };
  }
  return null;
}

// A file matches one specifier: of two keys on one target the later wins.
function byPath(mappings: ImportToPath): PathToImport {
  const paths: PathToImport = {};
  for (const [mappedImport, mappedPath] of Object.entries(mappings))
    paths[mappedPath] = mappedImport;
  return paths;
}

function resolveUsedMappings(
  workspace: WalkedImports,
  workspaceRoot: string,
  selected: ImportToPath
): Pick<UsedDependencies, 'internal' | 'internalKeys' | 'mappingImports'> {
  const sharedMappings = byPath(selected);
  const usedMappings = mappingCollector(Object.keys(selected));
  const ownKey = ownKeyResolver(selected, keyPrecedence(Object.keys(selected)));
  const matchesIgnoringCase = createCaseInsensitiveMatcher(sharedMappings);
  const caseOnlyMisses = new Set<string>();
  const specifiersInMappings = new Map<string, string>();

  for (const [fullFileName, edges] of workspace) {
    // Asset edges too: a `.json` or `.css` subpath of a mapping is checked like a script one (G4).
    const inMapping = isSharedMapping(fullFileName, sharedMappings);
    if (inMapping) {
      const fileName = path.relative(workspaceRoot, fullFileName);
      for (const { specifier } of edges) {
        if (isBare(specifier) && !specifiersInMappings.has(specifier)) {
          specifiersInMappings.set(specifier, fileName);
        }
      }
    }

    for (const { specifier, file, kind } of edges) {
      if (!file || kind === 'asset') continue;
      const own = isBare(specifier) ? ownKey(specifier, file) : null;
      const match = own ? { specifier, key: own } : matchMappingKey(file, sharedMappings);
      if (match) {
        // Inside a mapping, relative imports are the lib's own bundled code; only a barrel
        // imported by specifier is another entry point that must be published (core#135).
        const bySpecifier = !isNonBarrelImport(match.specifier) && specifier === match.specifier;
        if (!inMapping || bySpecifier) usedMappings.add(match.specifier, file, match.key);
      } else if (!inMapping && matchesIgnoringCase(file)) caseOnlyMisses.add(file);
    }
  }

  warnOnCaseOnlyMisses(caseOnlyMisses);

  return {
    internal: usedMappings.mappings,
    internalKeys: usedMappings.keys,
    mappingImports: specifiersInMappings,
  };
}

// The key an import by specifier resolved through, by TypeScript's precedence, when it maps the
// imported file under that specifier. Matching by path alone picks one of two keys on one file.
function ownKeyResolver(
  selected: ImportToPath,
  outranks: (key: string, other: string) => boolean
): (specifier: string, file: string) => string | null {
  const keys = Object.keys(selected);
  const exact = new Set(keys.filter(key => !key.includes('*')));
  const wildcards = keys
    .filter(key => key.includes('*'))
    .map(key => ({ key, ...parseWildcard(key) }));
  // Every bare edge asks, npm imports included, and the winner depends on the specifier alone.
  const winners = new Map<string, string | null>();

  const winnerOf = (specifier: string): string | null => {
    // An exact key outranks every wildcard.
    if (exact.has(specifier)) return specifier;
    let best: string | undefined;
    for (const { key, prefix, suffix } of wildcards) {
      if (specifier.length < prefix.length + suffix.length) continue;
      if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
      if (best === undefined || outranks(key, best)) best = key;
    }
    return best ?? null;
  };

  return (specifier, file) => {
    let best = winners.get(specifier);
    if (best === undefined) winners.set(specifier, (best = winnerOf(specifier)));
    if (best === null) return null;
    return matchMapping(file, { [selected[best]!]: best }) === specifier ? best : null;
  };
}

/**
 * Diagnosis only: never decides whether a mapping is used. Lower-casing the set once keeps it
 * cheap enough for every unmatched import, which is what makes a partial mismatch visible.
 */
function createCaseInsensitiveMatcher(sharedMappings: PathToImport): (filePath: string) => boolean {
  const lowerCased = Object.fromEntries(
    Object.entries(sharedMappings).map(([sharedPath, sharedImport]) => [
      sharedPath.toLowerCase(),
      sharedImport,
    ])
  );

  return filePath => matchMapping(filePath.toLowerCase(), lowerCased) !== null;
}

/**
 * A case-only hit means one directory spelled two ways: the workspace root (see
 * utils/disk-case.ts), or a mis-cased tsconfig `paths` value that TypeScript resolves anyway on a
 * case-insensitive filesystem. `removeUnusedDeps` covers all-pruned; only this sees a partial one.
 */
function warnOnCaseOnlyMisses(misses: ReadonlySet<string>): void {
  if (misses.size === 0) return;

  logger.warn(
    `${misses.size} import(s) match a shared mapping only when case is ignored, so those ` +
      `libraries were pruned from remoteEntry.json:\n` +
      [...misses].map(miss => `  - ${miss}`).join('\n')
  );
}
