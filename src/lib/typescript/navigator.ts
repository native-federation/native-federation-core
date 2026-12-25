import * as path from 'path';
import ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type {
  AliasMap,
  ImportEdge,
  ModuleNavigator,
  ProviderOptions,
  ResolveScope,
} from '../domain/core/providers.contract.js';
import { BASE_OPTIONS, compilerHost, readOrUndefined } from './host.js';
import { readAliases, readCompilerOptions } from './tsconfig.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { lexSpecifiers } from '../utils/lex-imports.js';
import { findOptimalExport, resolveExportsEntry } from '../utils/package/exports-resolver.js';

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

// Whether a `types` condition of an `exports` entry names the file.
function typesNamed(entry: unknown, file: string, dir: string, underTypes = false): boolean {
  if (typeof entry === 'string') return underTypes && path.join(dir, entry) === file;
  if (!entry || typeof entry !== 'object') return false;
  return Object.entries(entry).some(([key, value]) =>
    typesNamed(value, file, dir, underTypes || key === 'types')
  );
}

function nearestPackageJson(io: FileReaderPort, dir: string): string | undefined {
  for (let current = dir; ; current = path.dirname(current)) {
    const candidate = path.join(current, 'package.json');
    if (io.isFile(candidate)) return candidate;
    if (path.dirname(current) === current) return undefined;
  }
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

// Under `verbatimModuleSyntax`, or `importsNotUsedAsValues` `preserve` or `error` before
// TypeScript 5.5 (later versions ignore it), an import is dropped only when written `import type`.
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

// Much faster than a parse, but the lexer reads ES module syntax only: null for a file that may call
// `require` or holds a `/// <reference>`, is no plain JavaScript, or that the lexer rejects. Also for a
// workspace file, linked into node_modules or not: it may hold JSX, which the lexer misreads without
// rejecting it.
function tryLexSpecifiers(io: FileReaderPort, text: string, file: string): string[] | null {
  if (!/\.[mc]?js$/.test(file)) return null;
  if (/\brequire\s*[(/?]|\/\/\/\s*<reference\b/.test(text)) return null;
  if (!isInstalled(io.realpath(file))) return null;
  try {
    return lexSpecifiers(text, file).map(({ specifier }) => specifier);
  } catch {
    return null;
  }
}

export function createTypescriptNavigator(
  io: FileReaderPort,
  ctx: ProviderOptions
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
    (/^5\.[0-4]$/.test(ts.versionMajorMinor) &&
      (compilerOptions.importsNotUsedAsValues ?? ts.ImportsNotUsedAsValues.Remove) !==
        ts.ImportsNotUsedAsValues.Remove);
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
  const platform = ctx.platform ?? 'browser';

  // The script a package.json pairs with a declaration file, as a bundler resolves the subpath
  // whose types name it: `exports` when present, else `module`, else `main`.
  const packageScript = (declaration: string): string | undefined => {
    const pkgJsonPath = nearestPackageJson(io, path.dirname(declaration));
    if (!pkgJsonPath) return undefined;
    let pkg;
    try {
      pkg = createPackageJsonRepository(io).readJson(pkgJsonPath);
    } catch {
      return undefined;
    }
    const dir = path.dirname(pkgJsonPath);
    const types = pkg?.types ?? pkg?.typings;
    const exports = pkg?.exports;
    const subpaths =
      exports && typeof exports === 'object' && Object.keys(exports).some(k => k.startsWith('.'))
        ? exports
        : { '.': exports };
    const subpath =
      typeof types === 'string' && path.join(dir, types) === declaration
        ? '.'
        : Object.keys(subpaths).find(
            key => !key.includes('*') && typesNamed(subpaths[key], declaration, dir)
          );
    if (!subpath) return undefined;

    let script: string | undefined;
    if (exports !== undefined) {
      const entry = resolveExportsEntry(exports, subpath);
      const info = { entryPoint: dir, packageName: '', version: '', esm: true };
      const found = entry === undefined ? undefined : findOptimalExport(entry, info, platform);
      if (typeof found === 'object') script = found.entryPoint;
    } else if (subpath === '.') {
      const field = [pkg.module, pkg.main].find(value => typeof value === 'string' && value);
      if (field) script = path.join(dir, field);
    }
    return script && !DECLARATION.test(script) && io.isFile(script) ? script : undefined;
  };

  // A declaration file names a script it describes; the edge names the script, which is what runs.
  const scriptFor = (file: string): string => {
    const match = DECLARATION.exec(file);
    if (!match) return file;
    const script = file.slice(0, match.index) + `.${match[1]}js`;
    return io.isFile(script) ? script : (packageScript(file) ?? file);
  };

  const resolve = (specifier: string, fromFile: string, scope: ResolveScope): string | null => {
    if (!isNonRelative(specifier)) {
      const resolved = lookUp(specifier, fromFile, BASE_OPTIONS, scope);
      return resolved ? path.normalize(scriptFor(path.normalize(resolved.resolvedFileName))) : null;
    }
    // No app tsconfig compiles an installed file, so its bare imports resolve as a package's.
    const base = isInstalled(fromFile) ? BASE_OPTIONS : bareOptions;
    const options = { ...base, paths: scope.aliases as ts.MapLike<string[]> };
    const resolved = lookUp(specifier, fromFile, options, scope);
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
    const visit = (node: ts.Node): void => {
      hasJsx ||= isJsx(node);
      const edge = edgeOf(node, verbatim);
      if (edge) add(edge.specifier, edge.typeOnly);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);

    if (injected.helpers && isTypeScript(file)) add(injected.helpers, false);
    if (injected.jsx && hasJsx) {
      const importSource = jsxImportSource(text) ?? injected.jsx.source;
      add(`${importSource}/${injected.jsx.runtime}`, false);
    }
    return edges;
  };

  return { aliases: () => aliases, resolve, imports };
}
