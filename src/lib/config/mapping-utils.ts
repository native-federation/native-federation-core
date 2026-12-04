import type { WorkspaceMappingsBuilder } from '../domain/config/config-builders.contract.js';
import type {
  MappingConfigInput,
  NormalizedFederationConfig,
  NormalizedMappingConfig,
  ResolvedMappingEntries,
  SharedMappingEntry,
  SharedMappingPackageEntry,
} from '../domain/config/federation-config.contract.js';
import type { PreparedSkipList } from '../domain/config/skip-list.contract.js';
import type { ImportToPath, PathToImport } from '../domain/utils/mapped-path.contract.js';
import { isInSkipList } from './default-skip-list.js';
import { matchesExternal, matchesWildcard } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';

const ALL = '*';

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
  config: Pick<
    NormalizedFederationConfig,
    'sharedMappingsConfig' | 'sharedMappingPackages' | 'features'
  >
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
// resolving earlier would change what is published. See docs/architecture/shared-mappings.md.
export function resolveMappingEntries(
  mappings: ImportToPath,
  declared: Pick<
    NormalizedFederationConfig,
    'sharedMappingsConfig' | 'sharedMappingPackages' | 'features'
  >
): ResolvedMappingEntries {
  const prefixes = Object.keys(declared.sharedMappingPackages ?? {});
  return Object.fromEntries(
    Object.entries(mappings).map(([specifier, entryPoint]) => [
      specifier,
      {
        entryPoint,
        package: declaredPackageOf(specifier, prefixes) ?? specifier,
        config: resolveMappingConfig(specifier, declared),
      },
    ])
  );
}

// Only a .package() declaration groups mappings; every other mapping is a package of its own.
export function mappingPackageByImport(
  config: NormalizedFederationConfig
): ReadonlyMap<string, string> {
  const prefixes = Object.keys(config.sharedMappingPackages ?? {});
  const packages = new Map<string, string>();
  for (const mappedImport of Object.values(config.sharedMappings)) {
    packages.set(mappedImport, declaredPackageOf(mappedImport, prefixes) ?? mappedImport);
  }
  return packages;
}
