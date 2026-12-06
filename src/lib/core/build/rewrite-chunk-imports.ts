import * as path from 'path';
import { decode, encode } from '@jridgewell/sourcemap-codec';
import type { FileReaderPort, FileWriterPort } from '../../domain/utils/io-port.contract.js';
import { toChunkImport } from '../../domain/core/chunk.js';
import { lexImports } from '../../utils/lex-imports.js';

export interface SpecifierEdit {
  /** Offset of the first character of the specifier text (inside the quotes). */
  start: number;
  /** Offset just past the specifier text. */
  end: number;
  text: string;
}

// The edits are the only change, so the bundler's source map stays valid once `shiftSourceMap`
// moves the columns after an edit on the same line.
export function collectChunkImportEdits(
  sourceCode: string,
  fileName: string,
  chunkFiles: ReadonlySet<string>,
  importPrefix: string
): SpecifierEdit[] {
  const imports = lexImports(sourceCode, fileName);
  const edits: SpecifierEdit[] = [];

  for (const imp of imports) {
    // A wildcard in `bareImports` also keeps relative imports such as `./styles.css`.
    if (!imp.n?.startsWith('./') || !chunkFiles.has(imp.n.slice(2))) continue;

    // A dynamic import's span includes its quotes or backticks.
    const delimiter = imp.d > -1 ? 1 : 0;
    edits.push({
      start: imp.s + delimiter,
      end: imp.e - delimiter,
      text: toChunkImport(imp.n, importPrefix),
    });
  }

  return edits.sort((a, b) => a.start - b.start);
}

export function applyEdits(sourceCode: string, edits: SpecifierEdit[]): string {
  let result = '';
  let last = 0;

  for (const edit of edits) {
    result += sourceCode.slice(last, edit.start) + edit.text;
    last = edit.end;
  }

  return result + sourceCode.slice(last);
}

/**
 * Moves the generated columns of every segment that sits after an edit on the same line
 * by the length the edit added. Nothing else in the map is read or written, so sources,
 * names and original positions survive untouched.
 */
function shiftMappings(mappings: string, code: string, edits: SpecifierEdit[]): string {
  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) {
    if (code.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }

  let line = 0;
  const byLine = new Map<number, { start: number; end: number; delta: number }[]>();

  for (const edit of edits) {
    while (line + 1 < lineStarts.length && (lineStarts[line + 1] ?? Infinity) <= edit.start) line++;
    const lineStart = lineStarts[line] ?? 0;
    const list = byLine.get(line) ?? [];
    list.push({
      start: edit.start - lineStart,
      end: edit.end - lineStart,
      delta: edit.text.length - (edit.end - edit.start),
    });
    byLine.set(line, list);
  }

  const decoded = decode(mappings);

  for (const [editLine, list] of byLine) {
    for (const segment of decoded[editLine] ?? []) {
      let shift = 0;
      for (const edit of list) {
        if (edit.end <= segment[0]) {
          shift += edit.delta;
        } else if (edit.start < segment[0]) {
          // starts inside the replaced span: clamp to its start (defensive, real bundles
          // never map into the middle of a specifier literal)
          shift += edit.start - segment[0];
        }
      }
      segment[0] += shift;
    }
  }

  return encode(decoded);
}

const movesColumns = (edits: SpecifierEdit[]): boolean =>
  edits.some(e => e.text.length !== e.end - e.start);

// Rewriting a map re-serializes it, so one that no edit moves is left as the bundler wrote it.
export function shiftSourceMapText(
  mapPath: string,
  mapText: string,
  sourceCode: string,
  edits: SpecifierEdit[]
): string {
  if (!movesColumns(edits)) return mapText;

  const map = parseSourceMap<{ mappings?: string }>(mapPath, mapText);
  if (!map.mappings) return mapText;

  map.mappings = shiftMappings(map.mappings, sourceCode, edits);
  return JSON.stringify(map);
}

export function parseSourceMap<T>(mapPath: string, mapText: string): T {
  try {
    return JSON.parse(mapText) as T;
  } catch (cause) {
    throw new Error(`Could not parse the source map '${mapPath}'.`, { cause });
  }
}

export function shiftSourceMap(
  io: FileReaderPort & FileWriterPort,
  mapPath: string,
  sourceCode: string,
  edits: SpecifierEdit[]
): void {
  if (!movesColumns(edits) || !io.exists(mapPath)) return;
  const mapText = io.readText(mapPath);
  const shifted = shiftSourceMapText(mapPath, mapText, sourceCode, edits);
  if (shifted !== mapText) io.writeText(mapPath, shifted);
}

export function rewriteChunkImportsCore(
  io: FileReaderPort & FileWriterPort,
  filePath: string,
  chunkFiles: ReadonlySet<string>,
  importPrefix: string
): void {
  const sourceCode = io.readText(filePath);
  const edits = collectChunkImportEdits(
    sourceCode,
    path.basename(filePath),
    chunkFiles,
    importPrefix
  );
  if (edits.length === 0) return;

  io.writeText(filePath, applyEdits(sourceCode, edits));
  shiftSourceMap(io, `${filePath}.map`, sourceCode, edits);
}

export const SOURCE_MAP_COMMENT = /\/\/# sourceMappingURL=\S+\s*$/;
