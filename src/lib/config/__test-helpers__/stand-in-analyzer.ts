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
  ExportEntry,
  ImportEdge,
  ModuleAnalyzer,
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
  exports: exportsIn(parsing(io)),
  onlyForwards: onlyForwardsIn(parsing(io)),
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
  // No compiler answers a stylesheet or another file it cannot read.
  const named = /\.[mc]?[jt]sx?$/.test(target) ? [source, target] : [];
  const files = [...named, ...['ts', 'tsx', 'd.ts', 'js', 'jsx'].map(e => `${target}.${e}`)];
  return files.find(file => io.isFile(file)) ?? null;
}

// An exact key beats every wildcard, then the longest prefix wins.
const rank = ({ prefix, hasWildcard }: WildcardPattern) =>
  hasWildcard ? prefix.length : Number.POSITIVE_INFINITY;

function createNavigator(
  io: FileReaderPort,
  tsConfig?: string
): Omit<ModuleAnalyzer, 'exports' | 'onlyForwards'> {
  const parse = parsing(io);
  const fileAt = (target: string) => moduleAt(io, target);

  const find: (specifier: string, fromFile: string, aliases: AliasMap) => string | null = (
    specifier,
    fromFile,
    aliases
  ) => {
    if (specifier.startsWith('.')) return fileAt(path.resolve(path.dirname(fromFile), specifier));
    if (path.isAbsolute(specifier)) return fileAt(specifier);
    const matched = Object.keys(aliases)
      .map(key => ({ key, pattern: parseWildcard(key) }))
      .map(match => ({ ...match, capture: captureWildcard(specifier, match.pattern) }))
      .filter(({ capture }) => capture !== null)
      .sort((a, b) => rank(b.pattern) - rank(a.pattern))[0];
    for (const target of matched ? aliases[matched.key]! : []) {
      const file = fileAt(substituteWildcard(target, matched!.capture!));
      if (file) return file;
    }
    return null;
  };

  // Kept, as an analyzer may, so a spec notices a resolver core keeps too long.
  const resolver: ModuleAnalyzer['resolver'] = (
    aliases = tsConfig ? readPaths(io, tsConfig) : {}
  ) => {
    const known = new Map<string, string | null>();
    return (specifier, fromFile) => {
      const key = `${specifier}\0${path.dirname(fromFile)}`;
      if (!known.has(key)) known.set(key, find(specifier, fromFile, aliases));
      return known.get(key)!;
    };
  };

  return {
    aliases: file => readPaths(io, file),
    resolver,
    imports: file => {
      const source = parse(file);
      const edges: ImportEdge[] = [];
      const visit = (node: ts.Node): void => {
        const found = importOf(node);
        if (found) {
          edges.push({
            specifier: found.specifier,
            kind: found.typeOnly ? 'type' : 'value',
            ...(found.dynamic && { dynamic: true }),
          });
        }
        ts.forEachChild(node, visit);
      };
      if (source) visit(source);
      return edges;
    },
  };
}

function importOf(
  node: ts.Node
): { specifier: string; typeOnly: boolean; dynamic?: boolean } | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (!node.moduleSpecifier) return undefined;
    const typeOnly = ts.isExportDeclaration(node) ? node.isTypeOnly : node.importClause?.isTypeOnly;
    return { specifier: textOf(node.moduleSpecifier), typeOnly: !!typeOnly };
  }
  if (!ts.isCallExpression(node) || !node.arguments[0]) return undefined;
  const { expression, arguments: args } = node;
  const dynamic = expression.kind === ts.SyntaxKind.ImportKeyword;
  const loads = dynamic || (ts.isIdentifier(expression) && expression.text === 'require');
  return loads && ts.isStringLiteralLike(args[0]!)
    ? { specifier: args[0].text, typeOnly: false, dynamic }
    : undefined;
}

const textOf = (literal: ts.Expression) => (literal as ts.StringLiteral).text;

const onlyForwardsIn =
  (parse: Parse): ModuleAnalyzer['onlyForwards'] =>
  file =>
    !!parse(file)?.statements.every(
      s => ts.isImportDeclaration(s) || ts.isExportDeclaration(s) || isTypeDeclaration(s)
    );

const exportsIn =
  (parse: Parse): ModuleAnalyzer['exports'] =>
  file => {
    const source = parse(file);
    const statements: readonly ts.Statement[] = source?.statements ?? [];
    if (!statements.some(isModuleSyntax)) return null;
    const imported = new Map<string, Exported>();
    const types = new Set(statements.filter(isTypeDeclaration).map(s => s.name.text));
    for (const { importClause, moduleSpecifier } of statements.filter(ts.isImportDeclaration)) {
      if (!importClause) continue;
      const add = (name: ts.Identifier, from: string, typeOnly = importClause.isTypeOnly) =>
        imported.set(
          name.text,
          typeOnly ? { type: true } : { from: textOf(moduleSpecifier), imported: from }
        );
      const { name, namedBindings } = importClause;
      if (name) add(name, 'default');
      if (namedBindings && ts.isNamespaceImport(namedBindings)) add(namedBindings.name, '*');
      if (!namedBindings || !ts.isNamedImports(namedBindings)) continue;
      for (const e of namedBindings.elements) {
        add(e.name, (e.propertyName ?? e.name).text, importClause.isTypeOnly || e.isTypeOnly);
      }
    }

    const exportedAs = (name: string): Exported =>
      types.has(name) ? { type: true } : (imported.get(name) ?? { local: name });
    // `export default` keeps the value one of these has at that moment.
    const variables = statements
      .filter(ts.isVariableStatement)
      .filter(s => !(s.declarationList.flags & ts.NodeFlags.Const))
      .flatMap(declaredNames);

    const entries: ExportEntry[] = [];
    const add = (name: string, exported: Exported) => entries.push({ name, ...exported });
    for (const statement of statements) {
      if (ts.isExportAssignment(statement)) {
        if (statement.isExportEquals) return null;
        const { expression: value } = statement;
        const named = ts.isIdentifier(value) && !variables.includes(value.text);
        add('default', named ? exportedAs(value.text) : { local: 'default' });
      } else if (ts.isExportDeclaration(statement)) {
        const { exportClause, moduleSpecifier, isTypeOnly } = statement;
        const from = moduleSpecifier && textOf(moduleSpecifier);
        if (!exportClause) {
          if (!isTypeOnly) entries.push({ star: from! });
        } else if (ts.isNamespaceExport(exportClause)) {
          add(exportClause.name.text, isTypeOnly ? { type: true } : { from: from!, imported: '*' });
        } else {
          for (const e of exportClause.elements) {
            const local = (e.propertyName ?? e.name).text;
            if (isTypeOnly || e.isTypeOnly) add(e.name.text, { type: true });
            else if (from) add(e.name.text, { from, imported: local });
            else add(e.name.text, exportedAs(local));
          }
        }
      } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
        for (const name of declaredNames(statement)) {
          add(name, isErased(statement) ? { type: true } : { local: name });
        }
      }
    }
    return entries;
  };

type Exported = { local: string } | { from: string; imported: string } | { type: true };

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(m => m.kind === kind);

const isTypeDeclaration = (
  node: ts.Node
): node is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
  ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);

const isErased = (node: ts.Statement) =>
  isTypeDeclaration(node) || hasModifier(node, ts.SyntaxKind.DeclareKeyword);

const isModuleSyntax = (node: ts.Node) =>
  ts.isImportDeclaration(node) ||
  ts.isExportDeclaration(node) ||
  ts.isExportAssignment(node) ||
  hasModifier(node, ts.SyntaxKind.ExportKeyword);

function declaredNames(statement: ts.Statement): string[] {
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
