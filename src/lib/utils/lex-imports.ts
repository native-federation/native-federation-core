import { parse as parseFull } from 'es-module-lexer/js';
import { parse, type ImportSpecifier } from 'es-module-lexer/minimal';

// es-module-lexer misses the statement directly after a BOM; a space keeps every offset in place.
const blankBom = (sourceCode: string) => sourceCode.replace(/^\uFEFF/, ' ');

export function lexImports(sourceCode: string, fileName: string): readonly ImportSpecifier[] {
  return parse(blankBom(sourceCode), fileName)[0];
}

/** Does the source hold ES module syntax? `import()` does not count, since CommonJS may use it. */
export function hasEsmSyntax(sourceCode: string): boolean {
  // The minimal build does not report an empty `export {}`.
  return parseFull(blankBom(sourceCode))[3];
}

export interface SpecifierSpan {
  specifier: string;
  // Offsets of the specifier text, inside its quotes or backticks.
  start: number;
  end: number;
}

// The literal specifiers of `import`, `export … from` and `import()`, in source order.
export function lexSpecifiers(sourceCode: string, fileName: string): SpecifierSpan[] {
  return lexImports(sourceCode, fileName)
    .flatMap(({ n, s, e, d }) => {
      if (n === undefined) return [];
      // A dynamic import's span includes its quotes or backticks.
      const delimiter = d > -1 ? 1 : 0;
      return [{ specifier: n, start: s + delimiter, end: e - delimiter }];
    })
    .sort((a, b) => a.start - b.start);
}
