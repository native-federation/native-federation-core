import * as path from 'path';
import * as ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type {
  AliasMap,
  ImportEdge,
  ModuleNavigator,
  ProviderContext,
  ResolveScope,
} from '../domain/core/providers.contract.js';
import { BASE_OPTIONS, compilerHost, readOrUndefined } from './host.js';
import { readAliases, readCompilerOptions } from './tsconfig.js';

// Loaded, not compiled: a query (`?raw`) is the bundler's, so it is dropped before the test.
const ASSET =
  /\.(css|scss|sass|less|styl|json|html|txt|md|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|wasm|mp3|mp4|webm|wav)$/i;

const DECLARATION = /\.d\.([mc]?)ts$/;

const isNonRelative = (specifier: string) =>
  !specifier.startsWith('.') && !path.isAbsolute(specifier);

// The targets a specifier substitutes into, one per target of every alias it matches.
function aliasTargets(specifier: string, aliases: AliasMap): string[] {
  return Object.entries(aliases).flatMap(([key, targets]) => {
    const star = key.indexOf('*');
    if (star < 0) return key === specifier ? targets : [];
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (
      specifier.length < prefix.length + suffix.length ||
      !specifier.startsWith(prefix) ||
      !specifier.endsWith(suffix)
    ) {
      return [];
    }
    const capture = specifier.slice(prefix.length, specifier.length - suffix.length);
    return targets.map(target => target.replace('*', capture));
  });
}

const isInstalled = (file: string) => file.split(path.sep).includes('node_modules');

const isUnderTarget = (file: string, target: string) =>
  file === target || file.startsWith(target + '.') || file.startsWith(target + path.sep);

// The imports the compiler adds to a file it emits: helpers under `importHelpers`, the JSX runtime
// under the automatic transform. Every TypeScript file gets `tslib`, used or not (P3b2-11).
function injectedImports(options: ts.CompilerOptions) {
  const runtime =
    options.jsx === ts.JsxEmit.ReactJSX
      ? 'jsx-runtime'
      : options.jsx === ts.JsxEmit.ReactJSXDev
        ? 'jsx-dev-runtime'
        : null;
  return {
    helpers: options.importHelpers ? 'tslib' : null,
    jsx: runtime && { runtime, source: options.jsxImportSource ?? 'react' },
  };
}

// The compiler reads pragmas only from the comments that open the file.
function jsxImportSource(text: string): string | undefined {
  for (const range of ts.getLeadingCommentRanges(text, 0) ?? []) {
    const match = /@jsxImportSource\s+(\S+)/.exec(text.slice(range.pos, range.end));
    if (match) return match[1];
  }
  return undefined;
}

const isTypeScript = (file: string) => /\.[mc]?tsx?$/.test(file) && !DECLARATION.test(file);

const isJsx = (node: ts.Node) =>
  ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);

// Every named binding is `type`, and none is a default or namespace import.
function namedTypesOnly(
  elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[] | undefined
): boolean {
  return !!elements && elements.length > 0 && elements.every(e => e.isTypeOnly);
}

// Under `verbatimModuleSyntax` or `importsNotUsedAsValues: preserve` an import is dropped only
// when written `import type`.
function edgeOf(
  node: ts.Node,
  verbatim: boolean
): { specifier: string; typeOnly: boolean } | undefined {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    const namedTypes =
      !clause?.name &&
      !!bindings &&
      ts.isNamedImports(bindings) &&
      namedTypesOnly(bindings.elements);
    return {
      specifier: node.moduleSpecifier.text,
      typeOnly: !!clause?.isTypeOnly || (!verbatim && namedTypes),
    };
  }
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    const clause = node.exportClause;
    const namedTypes = !!clause && ts.isNamedExports(clause) && namedTypesOnly(clause.elements);
    return {
      specifier: node.moduleSpecifier.text,
      typeOnly: node.isTypeOnly || (!verbatim && namedTypes),
    };
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference) &&
    ts.isStringLiteral(node.moduleReference.expression)
  ) {
    return { specifier: node.moduleReference.expression.text, typeOnly: node.isTypeOnly };
  }
  if (
    ts.isCallExpression(node) &&
    node.arguments.length >= 1 &&
    ts.isStringLiteralLike(node.arguments[0]!) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  ) {
    return { specifier: node.arguments[0].text, typeOnly: false };
  }
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteral(node.argument.literal)
  ) {
    return { specifier: node.argument.literal.text, typeOnly: true };
  }
  return undefined;
}

export function createTypescriptNavigator(
  io: FileReaderPort,
  ctx: ProviderContext
): ModuleNavigator {
  // No tsConfig: bare imports resolve by the alias file; emit facts stay the tsConfig's (C08-6).
  const optionsFile = ctx.tsConfig ?? ctx.aliasSource;
  const resolution = optionsFile ? readCompilerOptions(io, optionsFile) : {};
  const compilerOptions = ctx.tsConfig ? resolution : {};
  const aliases = ctx.aliasSource
    ? readAliases(io, ctx.aliasSource, ctx.aliasSource === optionsFile ? resolution : undefined)
    : {};
  const injected = injectedImports(compilerOptions);
  const verbatim =
    !!compilerOptions.verbatimModuleSyntax ||
    compilerOptions.importsNotUsedAsValues === ts.ImportsNotUsedAsValues.Preserve;
  // A bare specifier resolves as the compile resolves it (`baseUrl`, package.json `imports`), with
  // the scope's aliases for `paths`; BASE_OPTIONS keeps every file kind loadable.
  const bareOptions: ts.CompilerOptions = {
    ...BASE_OPTIONS,
    ...resolution,
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    noLib: true,
  };
  const host = compilerHost(io);

  // A declaration file names a script it describes; the edge names the script, which is what runs.
  const scriptFor = (file: string): string => {
    const match = DECLARATION.exec(file);
    if (!match) return file;
    const script = file.slice(0, match.index) + `.${match[1]}js`;
    return io.isFile(script) ? script : file;
  };

  const resolve = (specifier: string, fromFile: string, scope: ResolveScope): string | null => {
    if (!isNonRelative(specifier)) {
      const resolved = ts.resolveModuleName(specifier, fromFile, BASE_OPTIONS, host).resolvedModule;
      return resolved ? path.normalize(scriptFor(resolved.resolvedFileName)) : null;
    }
    // No app tsconfig compiles an installed file, so its bare imports resolve as a package's.
    const base = isInstalled(fromFile) ? BASE_OPTIONS : bareOptions;
    const options = { ...base, paths: scope.aliases as ts.MapLike<string[]> };
    const resolved = ts.resolveModuleName(specifier, fromFile, options, host).resolvedModule;
    if (!resolved) return null;
    const file = path.normalize(resolved.resolvedFileName);
    // An installed package is a package, unless an alias names that very folder. A package
    // importing its own name resolves without the external flag, while TypeScript 5.0 sets it on
    // a package.json `imports` (`#x`) target, which is always the importer's own file.
    const external = resolved.isExternalLibraryImport && !specifier.startsWith('#');
    if (
      (external || isInstalled(file)) &&
      !aliasTargets(specifier, scope.aliases).some(target => isUnderTarget(file, target))
    ) {
      return null;
    }
    return path.normalize(scriptFor(file));
  };

  const imports = (file: string, scope: ResolveScope): readonly ImportEdge[] => {
    const text = readOrUndefined(io, file);
    if (text === undefined) return [];
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    // A declaration file only ever describes; nothing it imports runs.
    const declaration = DECLARATION.test(file);
    const edges: ImportEdge[] = [];
    const add = (specifier: string, typeOnly: boolean) => {
      const asset = ASSET.test(specifier.replace(/\?.*$/, ''));
      edges.push({
        specifier,
        file: resolve(specifier, file, scope),
        kind: asset ? 'asset' : typeOnly || declaration ? 'type' : 'value',
      });
    };

    for (const ref of source.referencedFiles) {
      add(isNonRelative(ref.fileName) ? `./${ref.fileName}` : ref.fileName, true);
    }
    for (const ref of source.typeReferenceDirectives) add(ref.fileName, true);

    let hasJsx = false;
    const visit = (node: ts.Node): void => {
      hasJsx ||= isJsx(node);
      const edge = edgeOf(node, verbatim);
      if (edge) add(edge.specifier, edge.typeOnly);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);

    if (injected.helpers && isTypeScript(file)) add(injected.helpers, false);
    if (injected.jsx && hasJsx && /\.[jt]sx$/.test(file)) {
      const importSource = jsxImportSource(text) ?? injected.jsx.source;
      add(`${importSource}/${injected.jsx.runtime}`, false);
    }
    return edges;
  };

  return { aliases: () => aliases, resolve, imports };
}
