import { parse, type ImportSpecifier } from 'es-module-lexer/minimal';

export function lexImports(sourceCode: string, fileName: string): readonly ImportSpecifier[] {
  // es-module-lexer misses the statement directly after a BOM; a space keeps every offset in place.
  const [imports] = parse(sourceCode.replace(/^\uFEFF/, ' '), fileName);
  return imports;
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
