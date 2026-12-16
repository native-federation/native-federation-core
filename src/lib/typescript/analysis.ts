import * as ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type {
  AnalysisSession,
  BindingId,
  ModuleAnalysis,
  Resolve,
} from '../domain/core/providers.contract.js';
import { BASE_OPTIONS, compilerHost, type ParseFile, parseFresh } from './host.js';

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

    // A clause names all it exports, so only a bare `export *` needs the module.
    if (statement.exportClause) continue;

    const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
    if (!module) {
      audit.complete = false;
      continue;
    }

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

// `bindingOf` ends on an alias only where the import resolves nowhere.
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

const EXTENSIONS = [
  ts.Extension.Dts,
  ts.Extension.Dmts,
  ts.Extension.Dcts,
  ts.Extension.Ts,
  ts.Extension.Tsx,
  ts.Extension.Mts,
  ts.Extension.Cts,
  ts.Extension.Js,
  ts.Extension.Jsx,
  ts.Extension.Mjs,
  ts.Extension.Cjs,
  ts.Extension.Json,
];

const extensionOf = (file: string): ts.Extension =>
  EXTENSIONS.find(ext => file.endsWith(ext)) ?? ts.Extension.Ts;

// TS 5.0-5.2 keep a file's module resolutions on it and reuse them for a file declaring an
// ambient module. A program fills the internal `ambientModuleNames` in.
const isReusable = (source: ts.SourceFile): boolean =>
  (source as { ambientModuleNames?: readonly string[] }).ambientModuleNames?.length === 0;

// The files of the provider's last program, shared by every session; see
// docs/architecture/mapping-imports.md.
interface ParsedFiles {
  last: ReadonlyMap<string, ts.SourceFile>;
}

// The program resolves only through `resolve`, so navigation and analysis cannot disagree: a
// package it is not given stays unresolved, and an `export *` from it declines. One program per
// session, built on the first question.
function createTypescriptSession(
  io: FileReaderPort,
  roots: readonly string[],
  resolve: Resolve,
  parsed: ParsedFiles,
  parse: ParseFile
): AnalysisSession {
  // Options are fixed and every file resolves through `resolve`, so path plus text identifies a
  // parsed file, and TypeScript does not bind a bound one again.
  const reuse: ParseFile = (file, text) => {
    const old = parsed.last.get(file);
    return old?.text === text ? old : parse(file, text);
  };
  const host: ts.CompilerHost = {
    ...compilerHost(io, reuse),
    resolveModuleNameLiterals: (literals, containingFile) =>
      literals.map(literal => {
        const file = resolve(literal.text, containingFile);
        return {
          resolvedModule: file
            ? { resolvedFileName: file, extension: extensionOf(file) }
            : undefined,
        };
      }),
  };
  let program: ts.Program | undefined;
  const surfaces = new Map<string, Surface | null>();
  // One issuer per program: an id and its ~n suffix mean nothing outside the program it came from.
  const idOf = bindingIds();

  const buildProgram = (): ts.Program => {
    const built = ts.createProgram(roots, BASE_OPTIONS, host);
    parsed.last = new Map(
      built
        .getSourceFiles()
        .filter(isReusable)
        .map(source => [source.fileName, source])
    );
    return built;
  };
  const currentProgram = (): ts.Program => (program ??= buildProgram());

  return {
    exports(file, { complete }) {
      const key = (complete ? 'C' : 'P') + file;
      const memo = surfaces.get(key);
      if (memo !== undefined) return memo;

      const value = surfaceOf(currentProgram(), idOf, file, complete);
      surfaces.set(key, value);
      return value;
    },
  };
}

export function createTypescriptAnalysis(
  io: FileReaderPort,
  parse: ParseFile = parseFresh
): ModuleAnalysis {
  const parsed: ParsedFiles = { last: new Map() };
  return {
    session: (roots, resolve) => createTypescriptSession(io, roots, resolve, parsed, parse),
  };
}
