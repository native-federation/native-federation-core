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
import { isSharedMapping, matchMapping } from './match-mapping.js';
import { byPath } from './mapping-utils.js';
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

function resolveUsedMappings(
  workspace: WalkedImports,
  workspaceRoot: string,
  selected: ImportToPath
): Pick<UsedDependencies, 'internal' | 'mappingImports'> {
  const sharedMappings = byPath(selected);
  const usedMappings: ImportToPath = {};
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
      const match = ownKey(specifier, file, selected) ?? matchMapping(file, sharedMappings);
      if (match) {
        // Inside a mapping, relative imports are the lib's own bundled code; only a barrel
        // imported by specifier is another entry point that must be published (core#135).
        const bySpecifier = !isNonBarrelImport(match) && specifier === match;
        if (!inMapping || bySpecifier) usedMappings[match] = file;
      } else if (!inMapping && matchesIgnoringCase(file)) caseOnlyMisses.add(file);
    }
  }

  warnOnCaseOnlyMisses(caseOnlyMisses);

  return { internal: usedMappings, mappingImports: specifiersInMappings };
}

// Of two keys on one file, an import by one of them marks that one; matching by path picks one.
function ownKey(specifier: string, file: string, selected: ImportToPath): string | null {
  const mappedPath = Object.hasOwn(selected, specifier) ? selected[specifier] : undefined;
  if (mappedPath === undefined) return null;
  return matchMapping(file, { [mappedPath]: specifier }) === specifier ? specifier : null;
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
