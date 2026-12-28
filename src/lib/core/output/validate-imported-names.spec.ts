import { describe, expect, it } from 'vitest';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { missingNames } from './validate-imported-names.js';

const missing = (entry: string, importer: string) => {
  const io = createMemoryIo().setFile('/dist/dep.js', entry).setFile('/dist/app.js', importer);
  const shared = [{ entries: { dep: 'dep.js' } }];
  return missingNames(io, '/dist', ['dep.js', 'app.js'], { shared } as never);
};

const ENTRY = `const a = 1; export { a, a as default, a as "x, y}" };`;

describe('missingNames', () => {
  it.each([
    ['a name', ENTRY, `import { a, gone as b } from 'dep';`, 'gone'],
    ['a minified name', ENTRY, `import{gone}from"dep";`, 'gone'],
    ['a re-exported name', ENTRY, `export { gone } from 'dep';`, 'gone'],
    ['a name beside a default', ENTRY, `import d, { gone } from 'dep';`, 'gone'],
    ['a default', `export const a = 1;`, `import d from 'dep';`, 'default'],
    ['a default named from', `export const a = 1;`, `import from from 'dep';`, 'default'],
    [
      'a default as a name',
      `export const a = 1;`,
      `import { default as d } from 'dep';`,
      'default',
    ],
    ['a default beside a namespace', `export {};`, `import d, * as ns from 'dep';`, 'default'],
  ])('reports %s', (_, entry, importer, name) => {
    expect(missing(entry, importer)).toEqual([
      `'dep' has no export '${name}' (imported by 'app.js').`,
    ]);
  });

  it.each([
    ['names it exports', ENTRY, `import d, { a as b, default as c } from 'dep';`],
    ['a string name', ENTRY, `import { "x, y}" as b } from 'dep';`],
    ['a name escaped in the entry only', `export { a as \\u0275a };`, `import { ɵa } from 'dep';`],
    ['a name escaped in the import only', `export { a as ɵng };`, `import{\\u0275ng}from"dep";`],
    ['a namespace import', `export {};`, `import * as ns from 'dep';`],
    ['a namespace re-export', `export {};`, `export * as ns from 'dep'; export * from 'dep';`],
    ['a side effect', `export {};`, `import 'dep';`],
    ['a dynamic import', `export {};`, `const { gone } = await import('dep');`],
    [
      'a phase import',
      `export {};`,
      `import defer * as ns from 'dep'; import source s from 'dep';`,
    ],
    ['import attributes', ENTRY, `import { a } from 'dep' with { type: 'json' };`],
    ['a byte order mark', `\uFEFFexport const a = 1;`, `\uFEFFimport { a } from 'dep';`],
    ['an entry with names of another file', `export * from 'other';`, `import { a } from 'dep';`],
    ['a package that is not shared', ENTRY, `import { gone } from 'host-sdk';`],
  ])('passes %s', (_, entry, importer) => {
    expect(missing(entry, importer)).toEqual([]);
  });
});
