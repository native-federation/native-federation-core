import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { NormalizedSharedMappingsConfig } from '../domain/config/federation-config.contract.js';
import type { PathToImport } from '../domain/utils/mapped-path.contract.js';
import type {
  FederationCache,
  ResettableMappingResolver,
} from '../domain/core/federation-cache.contract.js';
import { isModuleFile } from './match-mapping.js';
import { isUnderDir, toPosix } from '../utils/path-patterns.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { createRealPaths } from '../utils/real-paths.js';
import { logger } from '../utils/logger.js';
import type { AliasMap, ModuleAnalyzer, Resolve } from '../domain/core/analyzer.contract.js';
import { type WalkedEdge, walkImports } from './discovery/walk-imports.js';
import { type ExportSurface, isDeclaredIn, linkExports, remembered } from './link-exports.js';

// A resolve takes a specifier, so the last segment is re-spelled relative to its own directory.
function resolvePath(resolve: Resolve, rawPath: string): string | null {
  const absolute = path.resolve(rawPath);
  return resolve(
    './' + path.basename(absolute),
    path.join(path.dirname(absolute), '__nf_resolve__.ts')
  );
}

interface MappingSession {
  exports(file: string): ExportSurface | null;
  /** The files and packages a file runs when it loads, itself included. */
  runBy(file: string): ReadonlySet<string>;
  onlyForwards(file: string): boolean;
}

// `aliases` carries the mappings, so a barrel re-exporting a sibling through its published alias
// resolves rather than leaving the surface short.
function openSession(
  io: FileReaderPort,
  analyzer: ModuleAnalyzer,
  aliases: AliasMap
): MappingSession {
  const resolveAliased = analyzer.resolver(aliases);
  // Real paths, like the entry points: a file also reached through a symlink would be two bindings.
  const resolve: Resolve = (specifier, fromFile) => {
    const file = resolveAliased(specifier, fromFile);
    return file && path.normalize(io.realpath(file));
  };
  const walked = new Map<string, readonly WalkedEdge[]>();
  return {
    exports: linkExports(file => analyzer.exports(file), resolve),
    runBy: remembered(root => {
      // Adds what no earlier root led to, so each file is read once.
      walkImports(io, analyzer, [root], resolve, walked);
      const files = new Set([root]);
      for (const file of files) {
        for (const { kind, dynamic, specifier, file: found } of walked.get(file) ?? []) {
          // Of what leads to no file, only a package's name means the same in every folder.
          const name = /^[.#]/.test(specifier)
            ? path.join(path.dirname(file), specifier)
            : specifier;
          if (kind === 'asset') files.add(name);
          else if (kind !== 'type' && !dynamic) files.add(found ?? name);
        }
      }
      return files;
    }),
    // `runBy` also names packages, stylesheets and declarations, which do not show what runs.
    onlyForwards: remembered(
      file => walked.has(file) && isModuleFile(file) && analyzer.onlyForwards(file)
    ),
  };
}

export function mappingImportResolverFor(
  sharedMappings: NormalizedSharedMappingsConfig,
  io: FileReaderPort,
  { analyzer }: Pick<FederationCache, 'analyzer'>,
  options?: { isAppBuild: boolean }
): ResettableMappingResolver | undefined {
  if (Object.keys(sharedMappings).length === 0) return undefined;
  if (!analyzer) throw new Error('Internal: a shared mapping without an analyzer');
  return createMappingImportResolverCore(sharedMappings, io, analyzer, options);
}

// Takes the pruned mappings: an unpruned key rewrites onto an unpublished specifier.
export function createMappingImportResolverCore(
  sharedMappings: NormalizedSharedMappingsConfig,
  io: FileReaderPort,
  analyzer: ModuleAnalyzer,
  { isAppBuild } = { isAppBuild: false }
): ResettableMappingResolver {
  const entries = Object.values(sharedMappings).flatMap(pkg => Object.entries(pkg.entryPoints));
  // Normalize lets no two specifiers share a file.
  const candidates: PathToImport = Object.fromEntries(
    entries.map(([specifier, file]) => [file, specifier])
  );

  // A key may name a directory rather than a barrel file, so it resolves like an import would.
  // Longest dir first, so a `glob`-expanded secondary wins over the barrel above it.
  const resolveMappings = () => {
    // One per generation, so whatever a resolver caches is dropped by reset().
    const resolve = analyzer.resolver({});
    const resolved = Object.entries(candidates)
      .flatMap(([key, importName]) => {
        const resolvedKey = resolvePath(resolve, key);
        if (!resolvedKey) return [];
        // A mis-cased key resolves anyway on a case-insensitive fs, then fails every prefix
        // test against the spelling the bundler reports.
        const entryPoint = path.normalize(toDiskCaseCore(io, io.realpath(resolvedKey)));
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

    const aliases = Object.fromEntries(mappings.map(m => [m.importName, [m.entryPoint]]));
    const session = openSession(io, analyzer, aliases);
    return { root, mappings, session, resolve };
  };

  let resolved: ReturnType<typeof resolveMappings> | null = null;
  const warned = new Set<string>();

  const real = createRealPaths(io);

  // The one decline a library author can act on; every other one means "unknown" and stays silent.
  const warnUnpublished = (
    session: MappingSession,
    mapping: { entryPoint: string; importName: string } | undefined,
    target: string,
    targetNames: ExportSurface['names'] | null
  ): void => {
    if (!mapping) return;

    // Marked before the verdict: every importer asks again, and the answer holds until reset().
    const key = `${target}\0${mapping.importName}`;
    if (warned.has(key)) return;
    warned.add(key);

    // Required complete though the rewrite test is not: an unreadable `export *` may be
    // publishing the file after all, which is not the caller's to fix.
    const surface = session.exports(mapping.entryPoint);
    if (!surface?.complete) return;

    const missing = targetNames && [...targetNames.keys()].filter(name => !surface.names.has(name));
    // It publishes every name, but from another file.
    if (missing?.length === 0 && session.runBy(mapping.entryPoint).has(target)) return;

    const subject = missing?.length
      ? `${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', ...' : ''} from ${target}`
      : target;
    logger.warn(
      `'${mapping.importName}' does not re-export ${subject}, which the compiler imported ` +
        `directly, so that file is bundled into the consumer instead of shared. Re-export it ` +
        `from ${mapping.entryPoint} to have it shared under '${mapping.importName}'.`
    );
  };

  // Undefined when the import crosses into no other mapping: only those answers couple two bundles.
  const decide = (
    importedFile: string,
    importerFile: string,
    quiet = false
  ): string | null | undefined => {
    const { root, mappings, session, resolve } = (resolved ??= resolveMappings());

    // Both checks below are prefix tests, which an unnormalized `..` into a mapped lib slips past.
    const imported = real.file(importedFile);

    const importedPosix = toPosix(imported);
    if (!importedPosix.startsWith(root)) return undefined;
    const tail = importedPosix.slice(root.length);
    const containing = mappings.filter(m => tail === m.tail || tail.startsWith(m.tailPrefix));
    if (containing.length === 0) return undefined;

    const importer = real.file(importerFile);
    const target = resolvePath(resolve, imported);

    // A file mapped onto its own specifier needs no test, and the one below would wrongly decline
    // a barrel re-exporting a specifier it cannot read.
    const exact = containing.find(m => m.entryPoint === target);
    if (exact) {
      // An app file may run before the import map exists, and two bundles that wait for each other can
      // read an export before it is set.
      const isBundledIn =
        isUnderDir(importer, exact.dir) &&
        (isAppBuild || session.runBy(exact.entryPoint).has(importer));
      return isBundledIn ? null : exact.importName;
    }

    // Excluded, or the mapped lib's own bundle would import itself.
    const reachableFrom = containing.filter(m => !isUnderDir(importer, m.dir));
    if (reachableFrom.length === 0) return undefined;
    if (!target) return null;

    const surface = session.exports(target);
    const runsTarget = (m: { entryPoint: string }) => session.runBy(m.entryPoint).has(target);
    if (surface?.complete) {
      if (surface.names.size === 0) return null; // a side-effect import; the barrel runs more

      // The rewrite keeps the property access, so each binding must arrive under the same name.
      // Innermost first: a barrel and a deep entry point can share one directory.
      const carriers = reachableFrom.filter(({ entryPoint }) => {
        const published = session.exports(entryPoint)?.names;
        return published && [...surface.names].every(([name, id]) => published.get(name) === id);
      });
      if (carriers.length === 0) {
        if (!quiet) warnUnpublished(session, reachableFrom[0], target, surface.names);
        return null;
      }
      // A barrel can take every name from elsewhere, and then the file's own code never runs.
      const losesNothing = ({ entryPoint }: { entryPoint: string }) =>
        [...session.runBy(target)].every(
          f => session.runBy(entryPoint).has(f) || session.onlyForwards(f)
        );
      const carrier = isDeclaredIn(target, surface) ? carriers[0] : carriers.find(losesNothing);
      if (carrier) return carrier.importName;
      if (!quiet) warnUnpublished(session, carriers[0], target, null);
      return null;
    }
    // Not run means unpublished, which is actionable; run but unreadable is not.
    if (!quiet && !reachableFrom.some(runsTarget)) {
      warnUnpublished(session, reachableFrom[0], target, null);
    }
    return null;
  };

  const reset = () => {
    resolved = null;
    warned.clear();
    real.clear();
  };

  const resolveImport = (importedFile: string, importerFile: string): string | null =>
    decide(importedFile, importerFile) ?? null;

  const tableKey = (): string => {
    const { mappings } = (resolved ??= resolveMappings());
    return JSON.stringify(mappings.map(m => [m.importName, m.entryPoint]));
  };

  return Object.assign(resolveImport, { reset, decide, tableKey });
}
