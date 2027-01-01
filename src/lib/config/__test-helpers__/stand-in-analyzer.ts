// Core's own small analyzer, so its specs need no analyzer package. `analyzer.contract.ts` says what
// it must answer. Left out are syntax errors, and what only a compiler knows or adds: `extends`,
// `baseUrl`, conditions, injected imports, the rules for declaration files, `import x = require()`,
// `import('x').T` and `/// <reference>`.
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

// The compiler's own lookup, not core's `resolveModuleFile` and wildcard matching, or core's specs
// could not see where the two differ.
function lookUp(io: FileReaderPort, specifier: string, fromFile: string, aliases: AliasMap) {
  const options: ts.CompilerOptions = {
    allowJs: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: aliases as ts.MapLike<string[]>,
  };
  const host: ts.ModuleResolutionHost = {
    getCurrentDirectory: () => '/',
    fileExists: file => io.isFile(file),
    readFile: file => io.readText(file),
    directoryExists: dir => io.isDirectory(dir),
    realpath: file => io.realpath(file),
  };
  return ts.resolveModuleName(specifier, fromFile, options, host).resolvedModule;
}

function resolve(io: FileReaderPort, specifier: string, fromFile: string, aliases: AliasMap) {
  const found = lookUp(io, specifier, fromFile, aliases);
  if (!found) return null;
  const file = found.resolvedFileName;
  const isPath = specifier.startsWith('.') || path.isAbsolute(specifier);
  // A package that imports its own name is installed too, but not external to TypeScript.
  const isInstalled = found.isExternalLibraryImport || file.includes('/node_modules/');
  // A `#name` is left to core: an answer would hide from its specs how core reads `imports`.
  const isPackage =
    !isPath &&
    (isInstalled || specifier.startsWith('#')) &&
    file === lookUp(io, specifier, fromFile, {})?.resolvedFileName;
  return isPackage ? null : path.normalize(file);
}

function createNavigator(
  io: FileReaderPort,
  tsConfig?: string
): Omit<ModuleAnalyzer, 'exports' | 'onlyForwards'> {
  const parse = parsing(io);
  // Kept, as an analyzer may, so a spec notices a resolver core keeps too long.
  const resolver: ModuleAnalyzer['resolver'] = (
    aliases = tsConfig ? readPaths(io, tsConfig) : {}
  ) => {
    const known = new Map<string, string | null>();
    return (specifier, fromFile) => {
      const key = `${specifier}\0${path.dirname(fromFile)}`;
      if (!known.has(key)) known.set(key, resolve(io, specifier, fromFile, aliases));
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
    const isExport = ts.isExportDeclaration(node);
    const clause = isExport ? node : node.importClause;
    const names = isExport ? node.exportClause : node.importClause?.namedBindings;
    const elements = names && 'elements' in names && !clause?.name ? [...names.elements] : [];
    const allTypes = elements.length > 0 && elements.every(e => e.isTypeOnly);
    return { specifier: textOf(node.moduleSpecifier), typeOnly: !!clause?.isTypeOnly || allTypes };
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
    if (!source || !ts.isExternalModule(source)) return null;
    const { statements } = source;
    const imported = new Map<string, Exported>();
    const types = new Set(statements.filter(isTypeDeclaration).map(s => s.name.text));
    const values = new Set(statements.filter(s => !isTypeDeclaration(s)).flatMap(declaredNames));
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
      imported.get(name) ??
      (types.has(name) && !values.has(name) ? { type: true } : { local: name });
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
        const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
        for (const local of declaredNames(statement)) {
          add(isDefault ? 'default' : local, isErased(statement) ? { type: true } : { local });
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

function declaredNames(statement: ts.Statement): string[] {
  if (!ts.isVariableStatement(statement)) {
    return [(statement as ts.FunctionDeclaration).name?.text ?? 'default'];
  }
  const bound = (name: ts.BindingName): string[] =>
    ts.isIdentifier(name)
      ? [name.text]
      : name.elements.flatMap(e => (ts.isBindingElement(e) ? bound(e.name) : []));
  return statement.declarationList.declarations.flatMap(d => bound(d.name));
}
