import * as path from 'path';
import ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { PathToImport } from '../domain/utils/mapped-path.contract.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { isOutsideNodeModules, isUnderDir, toPosix } from '../utils/path-patterns.js';
import { toDiskCaseCore } from '../utils/disk-case.js';
import { logger } from '../utils/logger.js';
import type { AliasMap, BindingId } from './discovery/provider-shapes.js';

// The permissive superset of what a mapped lib can spell -- extensionless specifiers, directory
// indexes, node16's `./x.js` naming `x.ts` -- and it needs no tsconfig.
const BASE_OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.Latest,
  // Without this a .tsx file resolves but is dropped from the program: file inclusion filters
  // on the supported extensions, which only carry .tsx once `jsx` is set.
  jsx: ts.JsxEmit.Preserve,
  noLib: true,
  skipLibCheck: true,
};

/** Value exports only, keyed by the name an importer spells, resolved past re-export chains. */
type Surface = Map<string, BindingId>;

/**
 * `complete` false leaves the surface a lower bound: disqualifying for a target, whose names must
 * all be accounted for, not for an entry point, which only has to cover them. `ambiguous` holds
 * names two stars carry from different bindings, which ES exports as neither.
 */
interface StarExportAudit {
  complete: boolean;
  ambiguous: Map<string, Set<ts.Symbol>>;
}

function auditStarExports(
  program: ts.Program,
  checker: ts.TypeChecker,
  file: string,
  seen: Set<string>
): StarExportAudit {
  const audit: StarExportAudit = { complete: true, ambiguous: new Map() };
  if (seen.has(file)) return audit;
  seen.add(file);

  const source = program.getSourceFile(file);
  if (!source) return { complete: false, ambiguous: audit.ambiguous };

  const clash = (name: string, ...symbols: ts.Symbol[]) => {
    const set = audit.ambiguous.get(name) ?? new Set<ts.Symbol>();
    for (const symbol of symbols) set.add(symbol);
    audit.ambiguous.set(name, set);
  };

  const fromStars = new Map<string, ts.Symbol>();
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue;
    if (!statement.moduleSpecifier) continue;

    const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
    if (!module) {
      audit.complete = false;
      continue;
    }

    // `export * as ns from` publishes one namespace object, not the target's own bindings.
    if (statement.exportClause) continue;

    for (const exported of checker.getExportsOfModule(module)) {
      const earlier = fromStars.get(exported.name);
      if (earlier) {
        const [before, now] = [bindingOf(checker, earlier), bindingOf(checker, exported)];
        if (before !== now) {
          clash(exported.name, earlier, exported);
          // Two unresolved imports may be one binding, which ES does export.
          if (isUnresolved(before) || isUnresolved(now)) audit.complete = false;
        }
      }
      fromStars.set(exported.name, exported);
    }

    const target = module.declarations?.find(ts.isSourceFile);
    if (!target) continue;
    const nested = auditStarExports(program, checker, target.fileName, seen);
    audit.complete &&= nested.complete;
    for (const [name, clashing] of nested.ambiguous) clash(name, ...clashing);
  }

  return audit;
}

// The flag sits on the specifier or on the clause one or two levels above it, and erases the
// whole chain -- so the binding at the end of the chain cannot be asked whether it survived.
const isTypeOnlyAlias = (s: ts.Symbol): boolean =>
  !!s.declarations?.some(d =>
    [d, d.parent, d.parent?.parent].some(
      n => (n as { isTypeOnly?: boolean } | undefined)?.isTypeOnly
    )
  );

// TypeScript resolves every unresolved import to one shared unknown symbol, which would make any
// two of them the same binding, so the importing alias stands in as the binding instead.
const resolvesNowhere = (checker: ts.TypeChecker, alias: ts.Symbol): boolean =>
  checker.isUnknownSymbol(
    checker.getImmediateAliasedSymbol(alias) ?? checker.getAliasedSymbol(alias)
  );

// `bindingOf` ends on an alias where the import resolves nowhere, or in a cycle of re-exports.
const isUnresolved = (binding: ts.Symbol | null): boolean =>
  !!binding && (binding.flags & ts.SymbolFlags.Alias) !== 0;

function bindingOf(checker: ts.TypeChecker, s: ts.Symbol): ts.Symbol | null {
  const seen = new Set<ts.Symbol>();
  let current = s;
  while (current.flags & ts.SymbolFlags.Alias && !seen.has(current)) {
    if (isTypeOnlyAlias(current)) return null;
    seen.add(current);
    if (resolvesNowhere(checker, current)) return current;
    const next = checker.getImmediateAliasedSymbol(current);
    if (!next) return checker.getAliasedSymbol(current);
    current = next;
  }
  return current;
}

// Readable, not unique: a class static and a top-level binding, two instantiations of one generic
// member, or `declare module 'foo'` and `namespace foo` share a declaring file and name.
function readableId(binding: ts.Symbol): string {
  const declaration = binding.valueDeclaration ?? binding.declarations?.[0];
  if (!declaration) return `?#${binding.name}`;
  const names = [ts.isSourceFile(declaration) ? '*' : binding.name];
  for (let n = declaration.parent; n; n = n.parent) {
    if (ts.isModuleDeclaration(n) || ts.isEnumDeclaration(n)) names.unshift(n.name.text);
  }
  return `${declaration.getSourceFile().fileName}#${names.join('.')}`;
}

// A repeat is numbered, so equal ids mean the same symbol within one session.
function bindingIds(): (binding: ts.Symbol) => BindingId {
  const ids = new Map<ts.Symbol, BindingId>();
  const issued = new Set<BindingId>();
  return binding => {
    let id = ids.get(binding);
    if (id !== undefined) return id;
    const base = readableId(binding);
    id = base;
    for (let n = 1; issued.has(id); n++) id = `${base}~${n}`;
    issued.add(id);
    ids.set(binding, id);
    return id;
  };
}

type ParseFile = (file: string, text: string) => ts.SourceFile;

const parseFresh: ParseFile = (file, text) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

const isShareable = (sf: ts.SourceFile): boolean =>
  (sf as { ambientModuleNames?: readonly string[] }).ambientModuleNames?.length === 0;

// Parse and compiler options are fixed per resolver, so path plus text identifies a parsed file,
// and TypeScript skips binding a bound one. Never a file declaring an ambient module: TS 5.0-5.2
// keep its module resolutions on it and hand them back stale. A program fills the internal
// `ambientModuleNames` in, and only a session building its program parses, so the cache turns
// over there and a build that asks nothing keeps it.
export function reuseParsedFiles(parse: ParseFile = parseFresh): () => ParseFile {
  let lastParsed = new Map<string, ts.SourceFile>();
  return () => {
    let prior: Map<string, ts.SourceFile> | undefined;
    return (file, text) => {
      if (!prior) [prior, lastParsed] = [lastParsed, new Map()];
      const old = prior.get(file);
      prior.delete(file);
      const parsed = old?.text === text && isShareable(old) ? old : parse(file, text);
      lastParsed.set(file, parsed);
      return parsed;
    };
  };
}

function compilerHost(io: FileReaderPort, parse: ParseFile = parseFresh): ts.CompilerHost {
  // The contract lets `readText` throw, and an escaping error fails the bundler's build.
  const readText = (file: string): string | undefined => {
    try {
      return io.isFile(file) ? io.readText(file) : undefined;
    } catch {
      return undefined;
    }
  };

  const caseSensitive = ts.sys?.useCaseSensitiveFileNames ?? true;

  return {
    getSourceFile: file => {
      const text = readText(file);
      return text === undefined ? undefined : parse(file, text);
    },
    writeFile: () => {},
    getCanonicalFileName: file => (caseSensitive ? file : file.toLowerCase()),
    getNewLine: () => '\n',
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => 'lib.d.ts',
    fileExists: file => io.isFile(file),
    readFile: readText,
    directoryExists: dir => io.isDirectory(dir),
    getDirectories: dir => io.readDir(dir).filter(e => io.isDirectory(path.join(dir, e))),
    realpath: file => io.realpath(file),
    useCaseSensitiveFileNames: () => caseSensitive,
  };
}

function surfaceOf(
  program: ts.Program,
  idOf: (binding: ts.Symbol) => BindingId,
  file: string,
  requireComplete: boolean
): Surface | null {
  const source = program.getSourceFile(file);
  if (!source) return null;

  // A file TypeScript could not parse in full would under-report its exports.
  if (program.getSyntacticDiagnostics(source).length > 0) return null;

  const checker = program.getTypeChecker();
  const audit = auditStarExports(program, checker, file, new Set());
  if (requireComplete && !audit.complete) return null;

  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) return null;

  const surface: Surface = new Map();
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    // Only where the clash actually won: an explicit export of the same name shadows it.
    if (audit.ambiguous.get(exported.name)?.has(exported)) continue;
    const binding = bindingOf(checker, exported);
    // Types are erased, so a rewrite carrying one would resolve to undefined at runtime.
    // An unresolved import cannot tell a type from a value, so it counts as one.
    const isValue =
      binding &&
      (binding.flags & ts.SymbolFlags.Value ||
        (binding.flags & ts.SymbolFlags.Alias && resolvesNowhere(checker, binding)));
    if (isValue) surface.set(exported.name, idOf(binding));
  }
  return surface;
}

function resolve(host: ts.CompilerHost, rawPath: string): string | null {
  const absolute = path.resolve(rawPath);
  // `resolveModuleName` takes a specifier, not a path, so the last segment is re-spelled
  // relative to its own directory. Always relative, hence BASE_OPTIONS over the session's.
  const from = path.join(path.dirname(absolute), '__nf_resolve__.ts');
  const specifier = './' + path.basename(absolute);
  return (
    ts.resolveModuleName(specifier, from, BASE_OPTIONS, host).resolvedModule?.resolvedFileName ??
    null
  );
}

// The names a file exports in a statement of their own: `export { a }`, `export default a`.
const exportedLocals = (source: ts.SourceFile): string[] =>
  source.statements.flatMap(s => {
    if (ts.isExportAssignment(s)) return ts.isIdentifier(s.expression) ? s.expression.text : [];
    if (!ts.isExportDeclaration(s) || s.moduleSpecifier) return [];
    if (!s.exportClause || !ts.isNamedExports(s.exportClause)) return [];
    return s.exportClause.elements.map(e => (e.propertyName ?? e.name).text);
  });

const importedLocals = ({ importClause }: ts.ImportDeclaration): string[] => {
  const bindings = importClause?.namedBindings;
  const named = bindings && ts.isNamedImports(bindings) ? bindings.elements : [bindings];
  return [importClause, ...named].flatMap(n => n?.name?.text ?? []);
};

// The modules a file may export names of. An import counts only when the file exports what it binds.
function publishedSpecifiers(
  source: ts.SourceFile,
  literals: readonly ts.StringLiteralLike[]
): Set<string> {
  const exported = new Set(exportedLocals(source));
  const inPackage = !isOutsideNodeModules(source.fileName);
  const isPublished = ({ parent, text }: ts.StringLiteralLike): boolean => {
    // Typings may also declare their package's API in a file they only import.
    if (inPackage && ts.isExternalModuleNameRelative(text)) return true;
    if (ts.isImportDeclaration(parent)) return importedLocals(parent).some(n => exported.has(n));
    // `export … from`, `import x = require()`, `declare module`; not `import()` or an import type.
    return (
      ts.isExportDeclaration(parent) ||
      ts.isExternalModuleReference(parent) ||
      ts.isModuleDeclaration(parent)
    );
  };
  return new Set(literals.filter(isPublished).map(({ text }) => text));
}

type AnalysisSession = ReturnType<typeof createAnalysisSession>;

// `aliases` carries the mappings, so a barrel re-exporting a sibling through its published alias
// resolves rather than leaving the surface short. One session per build: its program is built on
// the first question and never reused.
export function createAnalysisSession(
  io: FileReaderPort,
  roots: readonly string[],
  aliases: AliasMap,
  parse: ParseFile = parseFresh
) {
  const options: ts.CompilerOptions = { ...BASE_OPTIONS, paths: aliases as ts.MapLike<string[]> };
  const host = compilerHost(io, parse);
  const resolutions = ts.createModuleResolutionCache('/', host.getCanonicalFileName);
  // Only a file that publishes a package's names needs its declarations; loading them for every
  // import keeps most of node_modules in memory. Per file, as a program keeps one answer per specifier.
  host.resolveModuleNameLiterals = (literals, fromFile, _redirect, _options, source) => {
    const published = publishedSpecifiers(source, literals);
    return literals.map(({ text }) => {
      const found = ts.resolveModuleName(text, fromFile, options, host, resolutions);
      const file = found.resolvedModule?.resolvedFileName;
      const unneeded = file && !isOutsideNodeModules(file) && !published.has(text);
      return unneeded ? { resolvedModule: undefined } : found;
    });
  };
  let program: ts.Program | undefined;
  const surfaces = new Map<string, Surface | null>();
  // One issuer per program: an id and its ~n suffix mean nothing outside the program it came from.
  const idOf = bindingIds();

  const currentProgram = (): ts.Program => (program ??= ts.createProgram(roots, options, host));

  return {
    reaches(file: string): boolean {
      return !!currentProgram().getSourceFile(file);
    },

    exports(file: string, { complete }: { complete: boolean }): Surface | null {
      const key = (complete ? 'C' : 'P') + file;
      const memo = surfaces.get(key);
      if (memo !== undefined) return memo;

      const value = surfaceOf(currentProgram(), idOf, file, complete);
      surfaces.set(key, value);
      return value;
    },
  };
}

export function mappingExportNames(filePath: string, io: FileReaderPort = nodeIo): Set<string> {
  const session = createAnalysisSession(io, [filePath], {});
  return new Set(session.exports(filePath, { complete: false })?.keys() ?? []);
}

/** The specifier to rewrite the import onto, or `null` to leave it alone. */
export interface MappingImportResolver {
  (importedFile: string, importerFile: string): string | null;

  /** Call where a build starts: a plugin outlives a rebuild, so its program would go stale. */
  reset(): void;
}

/**
 * Is a relative import landing inside a mapped lib expressible through that mapping's entry
 * point? Adapters keep the bundler hook; see PR #133 for why this decides it rather than them.
 *
 * `sharedMappings` must be post-`normalizeOptions`, expanded *and* pruned: an unexpanded key
 * warns, an unpruned one cannot be detected and rewrites onto an unpublished specifier. Pass
 * paths as the bundler reports them: the resolver realpaths their directories itself.
 *
 * App builds only: where the mappings are themselves the entry points every call is a
 * self-import, so nothing rewrites and the program is never built.
 */
export function createMappingImportResolver(sharedMappings: PathToImport): MappingImportResolver {
  return createMappingImportResolverCore(sharedMappings, nodeIo);
}

export function createMappingImportResolverCore(
  sharedMappings: PathToImport,
  io: FileReaderPort,
  parse: ParseFile = parseFresh
): MappingImportResolver {
  const host = compilerHost(io);
  const sessionParse = reuseParsedFiles(parse);
  const aliases: Record<string, string[]> = {};
  for (const [mappedPath, importName] of Object.entries(sharedMappings)) {
    (aliases[importName] ??= []).push(mappedPath);
  }

  const unexpanded = Object.keys(sharedMappings).filter(key => key.includes('*'));
  if (unexpanded.length > 0) {
    logger.warn(
      `Mapping resolver got ${unexpanded.length} unexpanded wildcard mapping(s), which cannot ` +
        `match anything: ${unexpanded.slice(0, 3).join(', ')}. Pass the 'sharedMappings' that ` +
        `'normalizeFederationOptions' leaves on the config, which has them expanded.`
    );
  }

  // A key may name a directory rather than a barrel file, so it resolves like an import would.
  // Longest dir first, so a `resolveGlob`-expanded secondary wins over the barrel above it.
  const resolveMappings = () => {
    const resolved = Object.entries(sharedMappings)
      .flatMap(([key, importName]) => {
        const resolvedKey = resolve(host, key);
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

    const session = createAnalysisSession(
      io,
      mappings.map(m => m.entryPoint),
      aliases,
      sessionParse()
    );
    return { root, mappings, session };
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
    session: AnalysisSession,
    mapping: { entryPoint: string; importName: string } | undefined,
    target: string,
    targetSurface: Surface | null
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

  const resolveImport: MappingImportResolver = (importedFile, importerFile) => {
    const { root, mappings, session } = (resolved ??= resolveMappings());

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

    const target = resolve(host, imported);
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
  resolveImport.reset = () => {
    resolved = null;
    warned.clear();
    realDirs.clear();
  };

  return resolveImport;
}
