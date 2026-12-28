import * as path from 'path';
import { parse } from 'es-module-lexer/minimal';
import ts from 'typescript';
import type {
  AliasMap,
  ImportEdge,
  ModuleNavigator,
  ProviderOptions,
  ResolveScope,
} from '../domain/core/providers.contract.js';
import type { FileReader } from './file-reader.js';
import { BASE_OPTIONS, compilerHost, readOrUndefined } from './host.js';
import { readAliases, readCompilerOptions } from './tsconfig.js';

const ASSET =
  /\.(css|scss|sass|less|styl|json|html|txt|md|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|wasm|mp3|mp4|webm|wav)$/i;

const DECLARATION = /\.d\.[mc]?ts$/;

const isNonRelative = (specifier: string) =>
  !specifier.startsWith('.') && !path.isAbsolute(specifier);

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

// What the compiler adds to a file it emits; every TypeScript file gets `tslib`, used or not.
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

function namedTypesOnly(
  elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[] | undefined
): boolean {
  return !!elements && elements.length > 0 && elements.every(e => e.isTypeOnly);
}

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

// Faster than a parse, but null where it could miss an import: it reads ES module syntax only, and
// misreads, without rejecting it, the JSX a workspace file (linked ones too) may hold.
function tryLexSpecifiers(io: FileReader, text: string, file: string): string[] | null {
  if (!/\.[mc]?js$/.test(file)) return null;
  if (/\brequire\s*[(/?]|\/\/\/\s*<reference\b/.test(text)) return null;
  if (!isInstalled(io.realpath(file))) return null;
  try {
    // The lexer misses the statement directly after a byte order mark, and lists by its own order.
    return [...parse(text.replace(/^\uFEFF/, ' '), file)[0]]
      .sort((a, b) => a.s - b.s)
      .flatMap(({ n }) => (n === undefined ? [] : [n]));
  } catch {
    return null;
  }
}

export function createTypescriptNavigator(io: FileReader, ctx: ProviderOptions): ModuleNavigator {
  const compilerOptions = ctx.tsConfig ? readCompilerOptions(io, ctx.tsConfig) : {};
  const injected = injectedImports(compilerOptions);
  // TypeScript 5.5 and later ignore `importsNotUsedAsValues`.
  const verbatim =
    !!compilerOptions.verbatimModuleSyntax ||
    (/^5\.[0-4]$/.test(ts.versionMajorMinor) &&
      (compilerOptions.importsNotUsedAsValues ?? ts.ImportsNotUsedAsValues.Remove) !==
        ts.ImportsNotUsedAsValues.Remove);
  // As the compile resolves a bare specifier, but with every file kind loadable and the conditions
  // of a bundler, which takes the ES module where `nodenext` may take the `require` one.
  const bareOptions: ts.CompilerOptions = {
    ...BASE_OPTIONS,
    ...compilerOptions,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    noLib: true,
  };
  const host = compilerHost(io);
  // TypeScript's cache does not look at a lookup's options. Within one folder a name always has the
  // same ones, so only the answers it passes on to other folders are turned off. `file => file` keeps
  // two spellings of one folder apart on a case-insensitive disk.
  const caches = new WeakMap<ResolveScope, ts.ModuleResolutionCache>();
  const lookUp = (
    specifier: string,
    fromFile: string,
    options: ts.CompilerOptions,
    scope: ResolveScope
  ): ts.ResolvedModuleFull | undefined => {
    let cache = caches.get(scope);
    if (!cache) {
      cache = {
        ...ts.createModuleResolutionCache('/', file => file),
        getFromNonRelativeNameCache: () => undefined,
      };
      caches.set(scope, cache);
    }
    return ts.resolveModuleName(specifier, fromFile, options, host, cache).resolvedModule;
  };
  const resolve = (specifier: string, fromFile: string, scope: ResolveScope): string | null => {
    if (!isNonRelative(specifier)) {
      const resolved = lookUp(specifier, fromFile, BASE_OPTIONS, scope);
      return resolved ? path.normalize(resolved.resolvedFileName) : null;
    }
    // No app tsconfig compiles an installed file, so its bare imports resolve as a package's.
    const base = isInstalled(fromFile) ? BASE_OPTIONS : bareOptions;
    const options = { ...base, paths: scope.aliases as ts.MapLike<string[]> };
    const resolved = lookUp(specifier, fromFile, options, scope);
    if (!resolved) return null;
    const file = path.normalize(resolved.resolvedFileName);
    // A package importing its own name resolves without the external flag, while TypeScript 5.0
    // sets it on a package.json `imports` (`#x`) target, which is always the importer's own file.
    const external = resolved.isExternalLibraryImport && !specifier.startsWith('#');
    if (
      (external || isInstalled(file)) &&
      !aliasTargets(specifier, scope.aliases).some(target => isUnderTarget(file, target))
    ) {
      return null;
    }
    return file;
  };

  const imports = (file: string, scope: ResolveScope): readonly ImportEdge[] => {
    const text = readOrUndefined(io, file);
    if (text === undefined) return [];
    const declaration = DECLARATION.test(file);
    const edges: ImportEdge[] = [];
    const add = (specifier: string, typeOnly: boolean) => {
      // A query (`?raw`) is the bundler's.
      const asset = ASSET.test(specifier.replace(/\?.*$/, ''));
      edges.push({
        specifier,
        file: resolve(specifier, file, scope),
        kind: asset ? 'asset' : typeOnly || declaration ? 'type' : 'value',
      });
    };

    const lexed = tryLexSpecifiers(io, text, file);
    if (lexed) {
      for (const specifier of lexed) add(specifier, false);
      return edges;
    }

    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    for (const ref of source.referencedFiles) {
      add(isNonRelative(ref.fileName) ? `./${ref.fileName}` : ref.fileName, true);
    }
    for (const ref of source.typeReferenceDirectives) add(ref.fileName, true);

    let hasJsx = false;
    // Not recursive: generated code nests deeper than the call stack.
    const pending: ts.Node[] = [source];
    for (let node = pending.pop(); node; node = pending.pop()) {
      hasJsx ||= isJsx(node);
      const edge = edgeOf(node, verbatim);
      if (edge) add(edge.specifier, edge.typeOnly);
      const children: ts.Node[] = [];
      ts.forEachChild(node, child => void children.push(child));
      for (let child = children.pop(); child; child = children.pop()) pending.push(child);
    }

    if (injected.helpers && isTypeScript(file)) add(injected.helpers, false);
    if (injected.jsx && hasJsx) {
      const importSource = jsxImportSource(text) ?? injected.jsx.source;
      add(`${importSource}/${injected.jsx.runtime}`, false);
    }
    return edges;
  };

  return { aliases: tsConfig => readAliases(io, tsConfig), resolve, imports };
}
