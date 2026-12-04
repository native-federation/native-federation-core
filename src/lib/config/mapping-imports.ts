import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { ResolvedMappingEntries } from '../domain/config/federation-config.contract.js';
import type { PathToImport } from '../domain/utils/mapped-path.contract.js';
import type {
  FederationCache,
  ResettableMappingResolver,
} from '../domain/core/federation-cache.contract.js';
import { isUnderDir, toPosix } from '../utils/path-patterns.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { logger } from '../utils/logger.js';
import type {
  AliasMap,
  AnalysisSession,
  BindingId,
  ModuleAnalysis,
  ModuleNavigator,
  Resolve,
  ResolveScope,
} from '../domain/core/providers.contract.js';
import { walkImports } from './discovery/walk-imports.js';

// A resolve takes a specifier, not a path, so the last segment is re-spelled relative to its own
// directory.
function resolvePath(resolve: Resolve, rawPath: string): string | null {
  const absolute = path.resolve(rawPath);
  return resolve(
    './' + path.basename(absolute),
    path.join(path.dirname(absolute), '__nf_resolve__.ts')
  );
}

interface MappingSession extends AnalysisSession {
  reaches(file: string): boolean;
}

// `aliases` carries the mappings, so a barrel re-exporting a sibling through its published alias
// resolves rather than leaving the surface short. Whether the barrels reach a file is core's own
// walk over the navigator's edges, taken only when a decline asks (G3).
function openSession(
  io: FileReaderPort,
  navigator: ModuleNavigator,
  analysis: ModuleAnalysis,
  roots: readonly string[],
  aliases: AliasMap
): MappingSession {
  const scope = { aliases };
  const session = analysis.session(roots, (specifier, fromFile) =>
    navigator.resolve(specifier, fromFile, scope)
  );
  let reached: ReadonlySet<string> | undefined;
  return {
    exports: (file, options) => session.exports(file, options),
    reaches: file =>
      (reached ??= new Set(walkImports(io, navigator, roots, scope).keys())).has(file),
  };
}

// Undefined when nothing is mapped, so an adapter installs no hook.
export function mappingImportResolverFor(
  sharedMappings: ResolvedMappingEntries,
  io: FileReaderPort,
  providers: Pick<FederationCache, 'navigator' | 'analysis'>
): ResettableMappingResolver | undefined {
  if (Object.keys(sharedMappings).length === 0) return undefined;
  const { navigator, analysis } = providers;
  // Normalize leaves both on the cache whenever a mapping survives.
  if (!navigator || !analysis) throw new Error('Internal: a shared mapping without providers');
  return createMappingImportResolverCore(sharedMappings, io, navigator, analysis);
}

// One specifier per file: the one in a declared `.package()`, else the first in code-unit order.
// See docs/architecture/mapping-imports.md.
function rewriteCandidates(entries: ResolvedMappingEntries): PathToImport {
  const packageSize = new Map<string, number>();
  for (const entry of Object.values(entries)) {
    packageSize.set(entry.package, (packageSize.get(entry.package) ?? 0) + 1);
  }
  const declared = (specifier: string) => {
    const pkg = entries[specifier]!.package;
    return pkg !== specifier || packageSize.get(pkg)! > 1;
  };

  const prefer = (a: string, b: string) => (declared(a) === declared(b) ? a < b : declared(a));

  const byEntryPoint = new Map<string, string>();
  for (const [specifier, { entryPoint }] of Object.entries(entries)) {
    const taken = byEntryPoint.get(entryPoint);
    if (taken === undefined || prefer(specifier, taken)) byEntryPoint.set(entryPoint, specifier);
  }
  return Object.fromEntries(byEntryPoint);
}

// Takes the pruned mappings: an unpruned key rewrites onto an unpublished specifier; see
// docs/architecture/mapping-imports.md.
export function createMappingImportResolverCore(
  sharedMappings: ResolvedMappingEntries,
  io: FileReaderPort,
  navigator: ModuleNavigator,
  analysis: ModuleAnalysis
): ResettableMappingResolver {
  const aliases: Record<string, string[]> = {};
  for (const [importName, { entryPoint }] of Object.entries(sharedMappings)) {
    (aliases[importName] ??= []).push(entryPoint);
  }
  const candidates = rewriteCandidates(sharedMappings);

  // A key may name a directory rather than a barrel file, so it resolves like an import would.
  // Longest dir first, so a `resolveGlob`-expanded secondary wins over the barrel above it.
  const resolveMappings = () => {
    // One per generation, so whatever a provider caches for the scope is dropped by reset().
    const scope: ResolveScope = { aliases: {} };
    const resolve: Resolve = (specifier, fromFile) => navigator.resolve(specifier, fromFile, scope);
    const resolved = Object.entries(candidates)
      .flatMap(([key, importName]) => {
        const resolvedKey = resolvePath(resolve, key);
        if (!resolvedKey) return [];
        // A mis-cased key resolves anyway on a case-insensitive fs, then fails every prefix
        // test against the spelling the bundler reports.
        // `toDiskCase` ends in `path.normalize`, which is backslash-separated on Windows,
        // while the target compared against it below is always posix.
        const entryPoint = toPosix(toDiskCaseCore(io, io.realpath(resolvedKey)));
        const dir = path.dirname(entryPoint);
        return [{ dir, dirPosix: toPosix(dir).replace(/\/+$/, ''), entryPoint, importName }];
      })
      .sort((a, b) => b.dir.length - a.dir.length);

    // Every mapping dir shares the workspace root, which whole-path compares re-walk per import.
    let root = resolved[0]?.dirPosix ?? '';
    for (const m of resolved) {
      let i = 0;
      while (i < root.length && root.charCodeAt(i) === m.dirPosix.charCodeAt(i)) i++;
      root = root.slice(0, i);
    }

    const mappings = resolved.map(({ dir, dirPosix, entryPoint, importName }) => {
      const tail = dirPosix.slice(root.length);
      return { dir, tail, tailPrefix: tail + '/', entryPoint, importName };
    });

    const session = openSession(
      io,
      navigator,
      analysis,
      mappings.map(m => m.entryPoint),
      aliases
    );
    return { root, mappings, session, resolve };
  };

  let resolved: ReturnType<typeof resolveMappings> | null = null;
  const warned = new Set<string>();

  // Mapping dirs are real paths, while a bundler may hand over a path through a symlinked dir
  // (`preserveSymlinks`, an npm-linked workspace package). Only the dir: the target is unresolved.
  const realDirs = new Map<string, string>();
  const realDir = (file: string): string => {
    const dir = path.dirname(file);
    let real = realDirs.get(dir);
    if (real === undefined) realDirs.set(dir, (real = io.realpath(dir)));
    return path.join(real, path.basename(file));
  };

  /**
   * The one decline a caller can act on: the entry point was readable and does not carry what the
   * target publishes. Every other decline means "unknown" and stays silent. Widening the barrel
   * makes the import rewritable rather than stopping it (#122).
   */
  const warnUnpublished = (
    session: MappingSession,
    mapping: { entryPoint: string; importName: string } | undefined,
    target: string,
    targetSurface: ReadonlyMap<string, BindingId> | null
  ): void => {
    if (!mapping) return;

    // Marked before the verdict: every importer of the target asks again within a build, and the
    // answer does not change until reset().
    const key = `${target}\0${mapping.importName}`;
    if (warned.has(key)) return;
    warned.add(key);

    // Required complete though the rewrite test is not: an unreadable `export *` may be
    // publishing the file after all, which is not the caller's to fix.
    const surface = session.exports(mapping.entryPoint, { complete: true });
    if (!surface) return;

    // Absent from the program, so there are no names to quote -- the file itself is the subject.
    const missing = targetSurface && [...targetSurface.keys()].filter(name => !surface.has(name));
    if (missing && missing.length === 0) return;

    const subject = missing
      ? `${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', ...' : ''} from ${target}`
      : target;
    logger.warn(
      `'${mapping.importName}' does not re-export ${subject}, which the compiler imported ` +
        `directly, so that file is bundled into the consumer instead of shared. Re-export it ` +
        `from ${mapping.entryPoint} to have it shared under '${mapping.importName}'.`
    );
  };

  const resolveImport = (importedFile: string, importerFile: string): string | null => {
    const { root, mappings, session, resolve } = (resolved ??= resolveMappings());

    // Both checks below are prefix tests, which an unnormalized `..` into a mapped lib slips past.
    const imported = realDir(path.resolve(importedFile));

    const importedPosix = toPosix(imported);
    if (!importedPosix.startsWith(root)) return null;
    const tail = importedPosix.slice(root.length);
    const containing = mappings.filter(m => tail === m.tail || tail.startsWith(m.tailPrefix));
    if (containing.length === 0) return null;

    // Excluded, or the mapped lib's own bundle would import itself.
    const importer = realDir(path.resolve(importerFile));
    const reachableFrom = containing.filter(m => !isUnderDir(importer, m.dir));
    // Nothing below can rewrite or warn when empty, and the two calls it skips build the program.
    if (reachableFrom.length === 0) return null;

    const target = resolvePath(resolve, imported);
    if (!target) return null;

    // A file mapped onto its own specifier needs no test, and the one below would wrongly decline
    // a barrel re-exporting a specifier it cannot read.
    const exact = reachableFrom.find(m => m.entryPoint === target);
    if (exact) return exact.importName;

    // The rewrite keeps the property access, so each binding must arrive under the same name.
    const targetSurface = session.exports(target, { complete: true });
    if (!targetSurface) {
      // Unreachable means unpublished, which is actionable; present-but-unreadable is not.
      if (!session.reaches(target)) warnUnpublished(session, reachableFrom[0], target, null);
      return null;
    }
    if (targetSurface.size === 0) return null; // a side-effect import; the barrel runs more
    const published = [...targetSurface];

    // Innermost first: a barrel and a deep entry point can share one directory.
    for (const mapping of reachableFrom) {
      const surface = session.exports(mapping.entryPoint, { complete: false });
      if (surface && published.every(([name, binding]) => surface.get(name) === binding)) {
        return mapping.importName;
      }
    }

    warnUnpublished(session, reachableFrom[0], target, targetSurface);
    return null;
  };

  // The next lookup starts a new session.
  const reset = () => {
    resolved = null;
    warned.clear();
    realDirs.clear();
  };

  return Object.assign(resolveImport, { reset });
}
