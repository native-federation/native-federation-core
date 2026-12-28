import { describe, expect, it } from 'vitest';
import { hasEsmSyntax } from '../lex-imports.js';
import { classifyByExtension, isCjsCandidate } from './esm-detection.js';

describe('classifyByExtension', () => {
  it('maps extensions to formats', () => {
    expect(classifyByExtension('/a/index.mjs')).toBe('esm');
    expect(classifyByExtension('/a/index.cjs')).toBe('cjs');
    expect(classifyByExtension('/a/index.js')).toBe('unknown');
  });

  it('treats unknown/extensionless entries as esm (never blindly required)', () => {
    expect(classifyByExtension('/a/index')).toBe('esm');
    expect(classifyByExtension('/a/index.json')).toBe('esm');
  });
});

describe('hasEsmSyntax', () => {
  it('detects top-level export/import statements', () => {
    expect(hasEsmSyntax(`export { Observable } from './internal/Observable';`)).toBe(true);
    expect(hasEsmSyntax(`export default foo;`)).toBe(true);
    expect(hasEsmSyntax(`import x from 'y';`)).toBe(true);
    expect(hasEsmSyntax(`export{a};import"b"`)).toBe(true);
  });

  it('detects a file with only import.meta or an empty export', () => {
    expect(hasEsmSyntax(`console.log(import.meta.url);`)).toBe(true);
    expect(hasEsmSyntax(`window.foo = 1;\nexport {};`)).toBe(true);
  });

  it('does not flag CommonJS/UMD or dynamic import as ESM', () => {
    expect(hasEsmSyntax(`!function(t,e){module.exports=e()}(this,function(){return {}})`)).toBe(
      false
    );
    expect(hasEsmSyntax(`const m = await import('x');`)).toBe(false);
  });

  it.each([
    ['a block comment', `/*\nimport x from 'pkg';\n*/\nexports.a = 1;`],
    ['a template literal', 'exports.a = `\nimport x from "pkg";\n`;'],
    ['a function named import$', `import$(exports, {});\nexports.VERSION = '1';`],
    ['a function whose name starts with import', `importDefault(exports);\nexports.a = 1;`],
  ])('is not fooled by %s', (_, source) => {
    expect(hasEsmSyntax(source)).toBe(false);
  });

  it('finds a statement after a byte order mark or a long banner', () => {
    expect(hasEsmSyntax(`\uFEFFexport * from './a.js';`)).toBe(true);
    expect(hasEsmSyntax(`/*${'x'.repeat(20_000)}*/\nexport * from './a.js';`)).toBe(true);
  });
});

describe('isCjsCandidate', () => {
  it('excludes ESM by metadata even when the entry is a plain .js (rxjs case)', () => {
    expect(
      isCjsCandidate({
        esm: true,
        entryPoint: '/n/rxjs/dist/esm/index.js',
        readSource: () => `export { Observable } from './internal/Observable';`,
      })
    ).toBe(false);
  });

  it('includes a UMD .js with no ESM metadata (dayjs case)', () => {
    expect(
      isCjsCandidate({
        esm: false,
        entryPoint: '/n/dayjs/dayjs.min.js',
        readSource: () => `!function(t,e){module.exports=e()}(this,function(){})`,
      })
    ).toBe(true);
  });

  it('excludes ambiguous .js when its source is ESM, even without metadata', () => {
    expect(
      isCjsCandidate({
        entryPoint: '/n/pkg/index.js',
        readSource: () => `export const x = 1;`,
      })
    ).toBe(false);
  });

  it('excludes ambiguous .js under a type:module package', () => {
    expect(isCjsCandidate({ entryPoint: '/n/pkg/index.js', packageType: 'module' })).toBe(false);
  });

  it('classifies by extension: .mjs → excluded, .cjs → included', () => {
    expect(isCjsCandidate({ entryPoint: '/n/pkg/index.mjs' })).toBe(false);
    expect(isCjsCandidate({ entryPoint: '/n/pkg/index.cjs' })).toBe(true);
  });

  it('includes a .cjs whatever the metadata says', () => {
    expect(isCjsCandidate({ esm: true, entryPoint: '/n/pkg/index.cjs' })).toBe(true);
  });

  it('excludes a .js the metadata calls ESM, even without ESM syntax', () => {
    expect(
      isCjsCandidate({
        esm: true,
        entryPoint: '/n/pkg/shim.js',
        readSource: () => `document.title = 'x';`,
      })
    ).toBe(false);
  });
});
