import * as path from 'path';
import ts from 'typescript';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { lexImports } from '../utils/lex-imports.js';
import { resolveModuleFile } from '../utils/module-file.js';
import { isOutsideNodeModules } from '../utils/path-patterns.js';
import type { ImportEdge } from './discovery/provider-shapes.js';

export function getExternalImportsCore(io: FileReaderPort, entryFilePath: string): string[] {
  const visited = new Set<string>();
  const externals = new Set<string>();

  function visit(filePath: string) {
    const absPath = path.resolve(filePath);
    if (visited.has(absPath)) return;
    visited.add(absPath);

    const file = resolveModuleFile(io, absPath);
    if (!file) return;

    for (const edge of parseImports(io, file)) {
      if (isExternal(edge.specifier)) externals.add(edge.specifier);
      else if (edge.file) visit(edge.file);
    }
  }

  visit(entryFilePath);

  return Array.from(externals);
}

function isExternal(specifier: string) {
  return !specifier.startsWith('.') && !path.isAbsolute(specifier);
}

export function parseImports(io: FileReaderPort, file: string): ImportEdge[] {
  const edges: ImportEdge[] = [];
  const text = io.readText(file);

  function addEdge(specifier: string) {
    const target = isExternal(specifier)
      ? null
      : resolveModuleFile(io, path.resolve(path.dirname(file), specifier));
    edges.push({ specifier, file: target });
  }

  const lexed = tryLexSpecifiers(io, text, file);
  if (lexed) {
    lexed.forEach(addEdge);
    return edges;
  }

  function walk(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier;
      if (moduleSpecifier && ts.isStringLiteral(moduleSpecifier)) {
        addEdge(moduleSpecifier.text);
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.escapedText === 'require' &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      addEdge(node.arguments[0].text);
    }

    // An external covers its subpaths, so a lazy import of one stays bare, and pruning it
    // leaves an import the import map cannot resolve (core#168).
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      addEdge(node.arguments[0].text);
    }

    ts.forEachChild(node, walk);
  }

  ts.forEachChild(ts.createSourceFile(file, text, ts.ScriptTarget.Latest), walk);
  return edges;
}

// Much faster than a parse, but the lexer reads ES module syntax only: null for a file that may call
// `require`, is no plain JavaScript, or that the lexer rejects. Also for a linked workspace package,
// whose source may hold JSX, which the lexer misreads without rejecting it.
function tryLexSpecifiers(io: FileReaderPort, text: string, file: string): string[] | null {
  if (!/\.[mc]?js$/.test(file) || /\brequire\s*[(/?]/.test(text)) return null;
  if (isOutsideNodeModules(io.realpath(file))) return null;
  try {
    return lexImports(text, file).flatMap(({ n }) => n ?? []);
  } catch {
    return null;
  }
}
