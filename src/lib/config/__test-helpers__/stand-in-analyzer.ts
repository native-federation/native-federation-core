// A small analyzer for core's specs, so they need no analyzer package. It reads plain
// ES modules in TypeScript syntax and the literal `paths` of one tsconfig, no more: what a compiler
// adds (`extends`, `baseUrl`, injected imports, declaration files) a spec cans, or the analyzer's own
// specs cover.
// Not read either: `import x = require()`, `import('x').T` and `/// <reference>`.
import * as path from 'path';
import ts from 'typescript';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import type {
  AliasMap,
  ImportEdge,
  ModuleAnalyzer,
  Resolve,
  ResolveScope,
} from '../../domain/core/analyzer.contract.js';
import {
  captureWildcard,
  parseWildcard,
  substituteWildcard,
  type WildcardPattern,
} from '../../utils/path-patterns.js';

// Also what normalize leaves on the FederationCache, for a spec that builds the cache itself.
export const standInAnalyzer = (io: FileReaderPort, tsConfig?: string): ModuleAnalyzer => ({
  ...createNavigator(io, tsConfig),
  ...createAnalysis(io),
});

export const standInOptions = (
  io: FileReaderPort,
  tsConfig?: string
): Required<Pick<NFAdapterOptions, 'analyzer'>> => ({
  analyzer: async ({ workspaceRoot }) =>
    standInAnalyzer(io, tsConfig && path.resolve(workspaceRoot, tsConfig)),
});

function readPaths(io: FileReaderPort, tsConfig: string): AliasMap {
  const paths: Record<string, string[]> =
    JSON.parse(io.readText(tsConfig)).compilerOptions?.paths ?? {};
  const absolute = (target: string) => path.resolve(path.dirname(tsConfig), target);
  return Object.fromEntries(
    Object.entries(paths).map(([key, targets]) => [key, targets.map(absolute)])
  );
}

type Parse = (file: string) => ts.SourceFile | undefined;

const parsing =
  (io: FileReaderPort): Parse =>
  file => {
    try {
      return ts.createSourceFile(file, io.readText(file), ts.ScriptTarget.Latest);
    } catch {
      return undefined;
    }
  };

// A session answers from one state of the disk.
function parsingOnce(io: FileReaderPort): Parse {
  const parse = parsing(io);
  const parsed = new Map<string, ReturnType<Parse>>();
  return file => {
    if (!parsed.has(file)) parsed.set(file, parse(file));
    return parsed.get(file);
  };
}

// As a compiler looks a path up, not with core's `resolveModuleFile`, or core's specs could not see
// where the two differ. A folder's package.json comes before its index file.
function moduleAt(io: FileReaderPort, target: string): string | null {
  const manifest = path.join(target, 'package.json');
  const { types, typings, main } = io.isFile(manifest) ? JSON.parse(io.readText(manifest)) : {};
  const entry = typings ?? types ?? main;
  return (
    scriptAt(io, target) ??
    (entry ? scriptAt(io, path.join(target, entry)) : null) ??
    scriptAt(io, path.join(target, 'index'))
  );
}

function scriptAt(io: FileReaderPort, target: string): string | null {
  // `./x.js` names x.ts first, `./x.jsx` x.tsx.
  const source = target.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
  const files = [source, target, ...['ts', 'tsx', 'd.ts', 'js', 'jsx'].map(e => `${target}.${e}`)];
  return files.find(file => io.isFile(file)) ?? null;
}

// An exact key beats every wildcard, then the longest prefix wins.
const rank = ({ prefix, hasWildcard }: WildcardPattern) =>
  hasWildcard ? prefix.length : Number.POSITIVE_INFINITY;

function createNavigator(io: FileReaderPort, tsConfig?: string): Omit<ModuleAnalyzer, 'session'> {
  const parse = parsing(io);
  const fileAt = (target: string) => moduleAt(io, target);

  const find: ModuleAnalyzer['resolve'] = (specifier, fromFile, scope) => {
    if (specifier.startsWith('.')) return fileAt(path.resolve(path.dirname(fromFile), specifier));
    if (path.isAbsolute(specifier)) return fileAt(specifier);
    const matched = Object.keys(scope.aliases)
      .map(key => ({ key, pattern: parseWildcard(key) }))
      .map(match => ({ ...match, capture: captureWildcard(specifier, match.pattern) }))
      .filter(({ capture }) => capture !== null)
      .sort((a, b) => rank(b.pattern) - rank(a.pattern))[0];
    for (const target of matched ? scope.aliases[matched.key]! : []) {
      const file = fileAt(substituteWildcard(target, matched!.capture!));
      if (file) return file;
    }
    return null;
  };

  // Kept per scope, as an analyzer may, so a spec notices a scope core keeps too long.
  const answers = new WeakMap<ResolveScope, Map<string, string | null>>();
  const resolve: ModuleAnalyzer['resolve'] = (specifier, fromFile, scope) => {
    const known = answers.get(scope) ?? new Map<string, string | null>();
    answers.set(scope, known);
    const key = `${specifier}\0${path.dirname(fromFile)}`;
    if (!known.has(key)) known.set(key, find(specifier, fromFile, scope));
    return known.get(key)!;
  };

  return {
    aliases: (file = tsConfig) => (file ? readPaths(io, file) : {}),
    resolve,
    imports: (file, scope) => {
      const source = parse(file);
      const edges: ImportEdge[] = [];
      const visit = (node: ts.Node): void => {
        const found = importOf(node);
        if (found) {
          const asset = /\.(css|json)$/.test(found.specifier);
          edges.push({
            specifier: found.specifier,
            file: resolve(found.specifier, file, scope),
            kind: asset ? 'asset' : found.typeOnly ? 'type' : 'value',
          });
        }
        ts.forEachChild(node, visit);
      };
      if (source) visit(source);
      return edges;
    },
  };
}

function importOf(node: ts.Node): { specifier: string; typeOnly: boolean } | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (!node.moduleSpecifier) return undefined;
    const typeOnly = ts.isExportDeclaration(node) ? node.isTypeOnly : node.importClause?.isTypeOnly;
    return { specifier: textOf(node.moduleSpecifier), typeOnly: !!typeOnly };
  }
  if (!ts.isCallExpression(node) || !node.arguments[0]) return undefined;
  const { expression, arguments: args } = node;
  const loads =
    expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(expression) && expression.text === 'require');
  return loads && ts.isStringLiteralLike(args[0]!)
    ? { specifier: args[0].text, typeOnly: false }
    : undefined;
}

const textOf = (literal: ts.Expression) => (literal as ts.StringLiteral).text;

// `complete` turns false once the file or a star export of it cannot be read as an ES module.
interface Surface {
  names: Map<string, string>;
  complete: boolean;
}

function createAnalysis(io: FileReaderPort): Pick<ModuleAnalyzer, 'session'> {
  return {
    session: (_roots, resolve) => {
      const parse = parsingOnce(io);
      return {
        exports: (file, { complete }) => {
          const surface = surfaceOf(parse, resolve, file, []);
          return complete && !surface.complete ? null : surface.names;
        },
      };
    },
  };
}

function surfaceOf(
  parse: Parse,
  resolve: Resolve,
  file: string,
  above: readonly string[]
): Surface {
  const names = new Map<string, string>();
  if (above.includes(file)) return { names, complete: true };
  const source = parse(file);
  if (!source || !source.statements.some(isModuleSyntax)) return { names, complete: false };

  // null is a type, which has no value export.
  const bindingIn = (literal: ts.Expression, name: string): string | null => {
    const target = resolve(textOf(literal), file);
    const surface = target ? surfaceOf(parse, resolve, target, [...above, file]) : undefined;
    const undecided = surface?.complete ? null : `${file}?${textOf(literal)}#${name}`;
    return surface?.names.get(name) ?? undecided;
  };
  const locals = new Map<string, string | null>();
  for (const statement of source.statements) {
    if (isTypeDeclaration(statement)) locals.set(statement.name.text, null);
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    const { name, namedBindings, isTypeOnly } = statement.importClause;
    const add = (local: string, imported: string, typeOnly: boolean) =>
      locals.set(local, typeOnly ? null : bindingIn(statement.moduleSpecifier, imported));
    if (name) add(name.text, 'default', isTypeOnly);
    if (!namedBindings || !ts.isNamedImports(namedBindings)) continue;
    for (const e of namedBindings.elements) {
      add(e.name.text, (e.propertyName ?? e.name).text, isTypeOnly || e.isTypeOnly);
    }
  }

  const stars: Surface[] = [];
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) {
      if (statement.isExportEquals) return { names, complete: false };
      names.set('default', `${file}#default`);
    } else if (ts.isExportDeclaration(statement)) {
      const { exportClause, moduleSpecifier } = statement;
      if (statement.isTypeOnly) continue;
      if (!exportClause) {
        const target = resolve(textOf(moduleSpecifier!), file);
        stars.push(
          target
            ? surfaceOf(parse, resolve, target, [...above, file])
            : { names: new Map(), complete: false }
        );
      } else if (ts.isNamedExports(exportClause)) {
        for (const e of exportClause.elements) {
          const local = (e.propertyName ?? e.name).text;
          const id = moduleSpecifier
            ? bindingIn(moduleSpecifier, local)
            : locals.has(local)
              ? locals.get(local)
              : `${file}#${local}`;
          if (id && !e.isTypeOnly) names.set(e.name.text, id);
        }
      } else names.set(exportClause.name.text, `${file}#*${exportClause.name.text}`);
    } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      for (const name of declaredNames(statement)) names.set(name, `${file}#${name}`);
    }
  }

  // ES exports a name two stars bind differently as neither; an unresolved import may be either.
  const starred = new Map<string, Set<string>>();
  for (const star of stars) {
    for (const [name, id] of star.names) {
      if (name === 'default' || names.has(name)) continue;
      starred.set(name, (starred.get(name) ?? new Set()).add(id));
    }
  }
  let complete = stars.every(star => star.complete);
  for (const [name, ids] of starred) {
    if (ids.size === 1) names.set(name, [...ids][0]!);
    else if ([...ids].some(id => id.includes('?'))) complete = false;
  }
  return { names, complete };
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(m => m.kind === kind);

const isTypeDeclaration = (
  node: ts.Node
): node is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
  ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);

const isModuleSyntax = (node: ts.Node) =>
  ts.isImportDeclaration(node) ||
  ts.isExportDeclaration(node) ||
  ts.isExportAssignment(node) ||
  hasModifier(node, ts.SyntaxKind.ExportKeyword);

function declaredNames(statement: ts.Statement): string[] {
  if (isTypeDeclaration(statement) || hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) {
    return [];
  }
  if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return ['default'];
  if (!ts.isVariableStatement(statement)) {
    return [(statement as ts.FunctionDeclaration).name!.text];
  }
  const bound = (name: ts.BindingName): string[] =>
    ts.isIdentifier(name)
      ? [name.text]
      : name.elements.flatMap(e => (ts.isBindingElement(e) ? bound(e.name) : []));
  return statement.declarationList.declarations.flatMap(d => bound(d.name));
}
