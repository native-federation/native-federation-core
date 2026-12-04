import type { WorkspaceMappingsBuilder } from '../domain/config/config-builders.contract.js';
import type {
  DeclaredFederationConfig,
  MappingConfigInput,
  NormalizedMappingConfig,
  ResolvedMappingPackage,
  ResolvedMappingPackages,
  SharedMappingEntry,
  SharedMappingPackageEntry,
} from '../domain/config/federation-config.contract.js';
import type { PreparedSkipList } from '../domain/config/skip-list.contract.js';
import type { ImportToPath, PathToImport } from '../domain/utils/mapped-path.contract.js';
import { isInSkipList } from './default-skip-list.js';
import { matchesExternal, matchesWildcard } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';

const ALL = '*';

type DeclaredMappingTables = Pick<
  DeclaredFederationConfig,
  'sharedMappingsConfig' | 'sharedMappingPackages' | 'features'
>;

/**
 * Sugar over the `sharedMappings` array form: `get()` returns entries that could equally
 * be written by hand. Without `only()` the selection is every tsconfig path mapping.
 */
export function mappingsFromWorkspace(baseCfg: MappingConfigInput = {}): WorkspaceMappingsBuilder {
  const selection: string[] = [];
  const patches: Array<{ patterns: string[]; cfg: Partial<MappingConfigInput> }> = [];
  const packages: SharedMappingPackageEntry[] = [];

  const select = (patterns: string[]) => {
    selection.push(...patterns);
    return builder;
  };

  const builder: WorkspaceMappingsBuilder = {
    only: select,
    filter: select,
    patch(patterns: string[], cfg: Partial<MappingConfigInput>) {
      patches.push({ patterns, cfg });
      return builder;
    },
    package(prefix: string, cfg: Omit<MappingConfigInput, 'build'> = {}) {
      const { build: _build, ...base } = baseCfg;
      packages.push({ ...base, ...cfg, package: prefix });
      return builder;
    },
    get(): SharedMappingEntry[] {
      const selected = selection.length > 0 ? [...selection] : [ALL];
      const entries: SharedMappingEntry[] = [...packages];

      for (const { patterns, cfg } of patches) {
        const kept = patterns.filter(p => isSelected(p, selected));

        for (const dropped of patterns.filter(p => !isSelected(p, selected))) {
          logger.warn(
            `[mappingsFromWorkspace] patch('${dropped}') is not covered by only() and was ignored.`
          );
        }

        if (kept.length > 0) entries.push([kept, { ...baseCfg, ...cfg }]);
      }

      // A selected pattern under a declared package takes the package's config, so it carries none.
      const prefixes = packages.map(entry => entry.package);
      const underPackage = selected.filter(p => declaredPackageOf(p, prefixes) !== undefined);
      const rest = selected.filter(p => !underPackage.includes(p));
      entries.push(...underPackage);
      // Patches precede the selection so first-match-wins resolves them first.
      if (rest.length > 0) entries.push([rest, baseCfg]);

      return entries;
    },
  };

  return builder;
}

function isSelected(pattern: string, selection: string[]): boolean {
  return selection.some(s => matchesWildcard(pattern, s));
}

/**
 * Wildcard mappings are only turned into concrete imports after the skip list has already been
 * applied to the raw patterns, so the expanded entries have to be filtered again here.
 */
export function withoutSkippedMappings(
  mappings: ImportToPath,
  skipList: PreparedSkipList
): ImportToPath {
  return Object.fromEntries(
    Object.entries(mappings).filter(([mappedImport]) => !isInSkipList(mappedImport, skipList))
  );
}

export interface MappingCollector {
  readonly mappings: ImportToPath;
  // The alias key each specifier came from.
  readonly keys: ReadonlyMap<string, string>;
  add(specifier: string, file: string, key: string): void;
}

// TypeScript's `paths` precedence between two keys that match one specifier: an exact key, else
// the longest prefix before '*', else the key listed first. See docs/architecture/shared-mappings.md.
export function keyPrecedence(
  keyOrder: readonly string[]
): (key: string, other: string) => boolean {
  const position = new Map(keyOrder.map((key, i) => [key, i]));
  const prefix = (key: string) => (key.includes('*') ? key.indexOf('*') : Infinity);
  return (key, other) =>
    prefix(key) !== prefix(other)
      ? prefix(key) > prefix(other)
      : (position.get(key) ?? Infinity) < (position.get(other) ?? Infinity);
}

// Of two keys that produce one specifier, keeps the file of the key `keyPrecedence` puts first. A
// key adding again replaces itself.
export function mappingCollector(keyOrder: readonly string[]): MappingCollector {
  const outranks = keyPrecedence(keyOrder);
  const mappings: ImportToPath = {};
  const keys = new Map<string, string>();
  return {
    mappings,
    keys,
    add(specifier, file, key) {
      const incumbent = keys.get(specifier);
      if (incumbent !== undefined && key !== incumbent && !outranks(key, incumbent)) return;
      mappings[specifier] = file;
      keys.set(specifier, key);
    },
  };
}

// A file matches one specifier: of two keys on one target the later wins, as the alias read did.
export function byPath(mappings: ImportToPath): PathToImport {
  const paths: PathToImport = {};
  for (const [mappedImport, mappedPath] of Object.entries(mappings))
    paths[mappedPath] = mappedImport;
  return paths;
}

/**
 * Sole owner of the mapping defaults. `includeSecondaries` collapses to a boolean the same way
 * `normalizeShared` does it, so both halves of `removeUnusedDeps` read one flag; `resolveGlob`
 * is lifted out because it steers wildcard expansion, not secondary entry points.
 */
export function normalizeMappingConfig(
  cfg: MappingConfigInput,
  mappingVersion: boolean
): NormalizedMappingConfig {
  const includeSecondaries =
    typeof cfg.includeSecondaries === 'object'
      ? !!cfg.includeSecondaries.keepAll
      : cfg.includeSecondaries;

  return {
    singleton: cfg.singleton ?? true,
    strictVersion: cfg.strictVersion ?? mappingVersion,
    ...(cfg.build && { build: cfg.build }),
    ...(cfg.chunks !== undefined && { chunks: cfg.chunks }),
    ...(cfg.requiredVersion !== undefined && { requiredVersion: cfg.requiredVersion }),
    ...(cfg.version !== undefined && { version: cfg.version }),
    ...(cfg.shareScope && { shareScope: cfg.shareScope }),
    ...(cfg.pool && { pool: cfg.pool }),
    ...(includeSecondaries !== undefined && { includeSecondaries }),
    ...(typeof cfg.includeSecondaries === 'object' &&
      cfg.includeSecondaries.resolveGlob && { resolveGlob: true }),
  };
}

/**
 * Looks a mapping's config up by its import name. Wildcard substitution rewrites imports
 * (`@org/ui/*` -> `@org/ui/button`), so the table is keyed by the pattern the user wrote and
 * matched, not compared. A declared package's config goes first; after that declaration order
 * decides: the first matching pattern wins. Falls back to the defaults so callers never re-state
 * them.
 */
export function resolveMappingConfig(
  importName: string,
  config: DeclaredMappingTables
): NormalizedMappingConfig {
  const packages = config.sharedMappingPackages ?? {};
  const declared = declaredPackageOf(importName, Object.keys(packages));
  if (declared !== undefined) return packages[declared]!;

  for (const [pattern, mappingConfig] of Object.entries(config.sharedMappingsConfig)) {
    if (matchesWildcard(importName, pattern)) return mappingConfig;
  }

  return normalizeMappingConfig({}, config.features.mappingVersion);
}

// The longest declared prefix the import is, or sits under at a '/'.
export function declaredPackageOf(
  importName: string,
  prefixes: readonly string[]
): string | undefined {
  let best: string | undefined;
  for (const prefix of prefixes) {
    if (!matchesExternal(importName, prefix)) continue;
    if (best === undefined || prefix.length > best.length) best = prefix;
  }
  return best;
}

// Runs once, on the final selection: a wildcard key's own config steers pruning and expansion, so
// resolving earlier would change what is published. A package's name resolves to the config every
// entry under it does. See docs/architecture/shared-mappings.md.
export function resolveMappingPackages(
  mappings: ImportToPath,
  declared: DeclaredMappingTables
): ResolvedMappingPackages {
  const prefixes = Object.keys(declared.sharedMappingPackages ?? {});
  const packages: ResolvedMappingPackages = {};
  for (const [specifier, entryPoint] of Object.entries(mappings)) {
    const name = declaredPackageOf(specifier, prefixes) ?? specifier;
    const pkg = (packages[name] ??= { ...resolveMappingConfig(name, declared), entryPoints: {} });
    pkg.entryPoints[specifier] = entryPoint;
  }
  return packages;
}

export interface MappingEntry {
  specifier: string;
  entryPoint: string;
  packageName: string;
  package: ResolvedMappingPackage;
}

// The per-specifier view, package by package.
export function mappingEntries(packages: ResolvedMappingPackages): MappingEntry[] {
  return Object.entries(packages).flatMap(([packageName, pkg]) =>
    Object.entries(pkg.entryPoints).map(([specifier, entryPoint]) => ({
      specifier,
      entryPoint,
      packageName,
      package: pkg,
    }))
  );
}
