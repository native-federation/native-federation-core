import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { carries, f, linked, type Files } from './__test-helpers__/linked-files.js';
import type { ExportEntry } from '../domain/core/analyzer.contract.js';
import { linkExports } from './link-exports.js';

// Each row has one in the other table that differs in the binding only, so a decline there means
// "another binding", not "gave up".
describe('linkExports', () => {
  const V = { 'x.ts': `export const V = {};`, 'y.ts': `export const V = {};` };
  const T = { 't.ts': `export interface V {}` };
  const own = { 'x.ts': `import { V } from 'pkg'; export { V };` };

  it.each<[string, Files]>([
    ['a star', { ...V, 'index.ts': `export * from './x';` }],
    [
      'a named re-export, through a star',
      { ...V, 'index.ts': `export { V } from './mid';`, 'mid.ts': `export * from './x';` },
    ],
    [
      'an import and an export apart',
      { ...V, 'index.ts': `import { V as W } from './x'; export { W as V };` },
    ],
    [
      'a star and a named re-export',
      {
        ...V,
        'index.ts': `export * from './re'; export * from './x';`,
        're.ts': `export { V } from './x';`,
      },
    ],
    [
      'two named re-exports',
      {
        ...V,
        'index.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export { V } from './x';`,
        'b.ts': `export { V } from './x';`,
      },
    ],
    [
      'a clash its own export settles',
      { ...V, 'index.ts': `export * from './x'; export * from './y'; export { V } from './x';` },
    ],
    [
      'the value that shadows another, in files that star each other',
      {
        'x.ts': `export * from './d'; export * from './y'; export const V = {}; export const W = {};`,
        'd.ts': `export * from './x';`,
        'y.ts': V['y.ts'],
        'index.ts': `export { W, V } from './x';`,
      },
    ],
    [
      'a default, by name',
      { 'x.ts': `export default class {}`, 'index.ts': `export { default } from './x';` },
    ],
    [
      'a default the barrel imports and exports as its own',
      { 'x.ts': `export default class {}`, 'index.ts': `import D from './x'; export default D;` },
    ],
    [
      'a default the file itself imports',
      {
        'y.ts': `export default class {}`,
        'x.ts': `import D from './y'; export default D;`,
        'index.ts': `import './x'; export { default } from './y';`,
      },
    ],
    [
      'a const as default and by name',
      {
        'x.ts': `const V = {}; export { V }; export default V;`,
        'index.ts': `export { V, V as default } from './x';`,
      },
    ],
    [
      'the whole of another module',
      {
        ...V,
        'x.ts': `export * as ns from './y';`,
        'index.ts': `import './x'; import * as ns from './y'; export { ns };`,
      },
    ],

    [
      'a name that is not there, which the barrel has too',
      {
        'w.ts': `export const A = {};`,
        'x.ts': `export { B } from './w'; export const V = {};`,
        'index.ts': `export * from './x';`,
      },
    ],

    // Types
    [
      'a value beside a type',
      {
        ...T,
        'x.ts': `export { V as T } from './t'; export const v = 1;`,
        'index.ts': `export * from './x';`,
      },
    ],
    [
      'a type and a value of one name, in one file',
      { 'x.ts': `export interface V {} export const V = {};`, 'index.ts': `export * from './x';` },
    ],
    [
      'the same, with the value first',
      { 'x.ts': `export const V = {}; export type V = 1;`, 'index.ts': `export * from './x';` },
    ],
    [
      'a value that hides the type a star of it carries',
      {
        ...T,
        'x.ts': `export * from './t'; export const V = {};`,
        'index.ts': `export * from './x';`,
      },
    ],
    [
      'a value beside a type an unread star could hide',
      {
        'z.ts': `export interface T {} export * from 'pkg';`,
        'x.ts': `export { T } from './z'; export const V = {};`,
        'index.ts': `export { V } from './x';`,
      },
    ],
    [
      'a value beside an unresolved type',
      {
        'x.ts': `import type { T } from 'pkg'; export { T }; export const v = 1;`,
        'index.ts': `export * from './x';`,
      },
    ],

    // Files core cannot read
    ['an unresolved import, by a star', { ...own, 'index.ts': `export * from './x';` }],
    ['an unresolved import, by name', { ...own, 'index.ts': `export { V } from './x';` }],
    [
      "export { V } from 'pkg'",
      { 'x.ts': `export { V } from 'pkg';`, 'index.ts': `export * from './x';` },
    ],
    [
      "export { default } from 'pkg'",
      { 'x.ts': `export { default } from 'pkg';`, 'index.ts': `export { default } from './x';` },
    ],
    [
      "export * as ns from 'pkg'",
      { 'x.ts': `export * as ns from 'pkg';`, 'index.ts': `export * from './x';` },
    ],
    [
      'a name of one `export =` file, taken by both',
      {
        'eq.ts': `class C { static X = 2; } export = C;`,
        'x.ts': `export { X } from './eq';`,
        'index.ts': `import './x'; export { X } from './eq';`,
      },
    ],
  ])('carries it: %s', (_, files) => {
    expect(carries(linked(files), 'index.ts', 'x.ts')).toBe(true);
  });

  it.each<[string, Files]>([
    ['a renamed re-export', { ...V, 'index.ts': `export { V as W } from './x';` }],
    [
      'a name that is not there, which the barrel leaves out',
      {
        'w.ts': `export const A = {};`,
        'x.ts': `export { B } from './w'; export const V = {};`,
        'index.ts': `export { V } from './x';`,
      },
    ],
    [
      'two names swapped',
      {
        'x.ts': `export const A = {}; export const B = {};`,
        'index.ts': `export { A as B, B as A } from './x';`,
      },
    ],
    ['the name from another file', { ...V, 'index.ts': `import './x'; export { V } from './y';` }],
    ['two stars that clash', { ...V, 'index.ts': `export * from './x'; export * from './y';` }],
    [
      'three stars, one ambiguous itself',
      {
        ...V,
        'index.ts': `export * from './x'; export * from './b'; export * from './c';`,
        'b.ts': `export * from './d'; export * from './e';`,
        'c.ts': `export const V = 2;`,
        'd.ts': `export const V = 3;`,
        'e.ts': `export const V = 4;`,
      },
    ],
    [
      'the value the file shadows, in files that star each other',
      {
        'x.ts': `export * from './d'; export * from './y'; export const V = {}; export const W = {};`,
        'd.ts': `export * from './x';`,
        'y.ts': V['y.ts'],
        'index.ts': `export { W } from './x'; export { V } from './y';`,
      },
    ],
    [
      'a default, by a star',
      { 'x.ts': `export default class {}`, 'index.ts': `export * from './x';` },
    ],
    [
      'a default that keeps the first value of a variable',
      {
        'x.ts': `let V = 1; export { V }; export default V; V = 2;`,
        'index.ts': `export { V, V as default } from './x';`,
      },
    ],
    [
      'the whole of a CommonJS file, which each importer wraps itself',
      {
        'c.js': `exports.V = {};`,
        'x.ts': `export * as ns from './c.js';`,
        'index.ts': `import './x'; export * as ns from './c.js';`,
      },
    ],

    // Types
    ['a type-only import', { ...V, 'index.ts': `import type { V } from './x'; export { V };` }],
    [
      'a type-only hop',
      {
        ...V,
        'index.ts': `export * from './mid';`,
        'mid.ts': `import type { V } from './x'; export { V };`,
      },
    ],
    [
      'a value one star carries, and another as a type',
      { ...V, ...T, 'index.ts': `export * from './x'; export * from './t';` },
    ],
    [
      'the same, with the type behind a re-export that does not say so',
      {
        ...V,
        ...T,
        'index.ts': `export * from './x'; export * from './a';`,
        'a.ts': `export { V } from './t';`,
      },
    ],
    [
      'a type of its own over the value of a star',
      { ...V, 'index.ts': `export * from './x'; export interface V {}` },
    ],
    [
      'a type that hides a value in the file between',
      {
        ...V,
        'mid.ts': `export type { V } from './y'; export * from './x';`,
        'index.ts': `export { V } from './mid';`,
      },
    ],

    // Files core cannot read
    [
      'a name an unread star could hold',
      {
        'z.ts': `export * from 'pkg';`,
        'x.ts': `export { T } from './z'; export const V = {};`,
        'index.ts': `export { V } from './x';`,
      },
    ],
    [
      'the same unresolved import made twice',
      { ...own, 'index.ts': `import './x'; import { V } from 'pkg'; export { V };` },
    ],
    [
      'another unresolved import under the name',
      { ...own, 'index.ts': `import './x'; import { W as V } from 'pkg'; export { V };` },
    ],
    [
      'stars with different unresolved imports',
      {
        ...own,
        'index.ts': `export * from './x'; export * from './y';`,
        'y.ts': `import { W as V } from 'pkg'; export { V };`,
      },
    ],
    [
      'export { default } from another package',
      {
        'x.ts': `export { default } from 'pkg';`,
        'index.ts': `import './x'; export { default } from 'other';`,
      },
    ],
    [
      'export * as ns from another package',
      {
        'x.ts': `export * as ns from 'pkg';`,
        'index.ts': `import './x'; export * as ns from 'other';`,
      },
    ],
    [
      'a name the barrel stars from a CommonJS file',
      {
        'x.ts': `export { V } from './c.js';`,
        'index.ts': `import './x'; export * from './c.js';`,
        'c.js': `exports.V = 'v';`,
      },
    ],
    [
      'two stars publishing one package name',
      {
        'index.ts': `import './x'; export { A } from './a'; export { B } from './b';`,
        'x.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export { V } from 'pkg'; export class A {}`,
        'b.ts': `import { V } from 'pkg'; export { V }; export class B {}`,
      },
    ],
    [
      'a class static and a top-level value of one name',
      {
        't.ts': `export const X = 1; export class C { static X = 2; }`,
        'eq.ts': `import { C } from './t'; export = C;`,
        'x.ts': `export { X } from './eq';`,
        'index.ts': `import './x'; export * from './t';`,
      },
    ],
    [
      'two instantiations of a generic property',
      {
        'box.d.ts': `export interface Box<T> { value: T }`,
        'a.d.ts': `import type { Box } from './box'; declare const a: Box<number>; export = a;`,
        'b.d.ts': `import type { Box } from './box'; declare const b: Box<string>; export = b;`,
        'x.ts': `export { value } from './a';`,
        'index.ts': `import './x'; export { value } from './b';`,
      },
    ],
  ])('does not carry it: %s', (_, files) => {
    expect(carries(linked(files), 'index.ts', 'x.ts')).toBe(false);
  });

  it('answers null for a file that cannot be listed', () => {
    const surfaceOf = linked({ 'c.js': `exports.V = {};` });
    expect(surfaceOf(f('c.js'))).toBeNull();
    expect(surfaceOf(f('missing.ts'))).toBeNull();
  });

  it('visits a file once however many stars lead to it', () => {
    const layers = 40;
    const entries = (file: string): ExportEntry[] => {
      const layer = Number(path.basename(file, '.ts').slice(1));
      return layer === layers
        ? [{ name: path.basename(file)[0]!, local: 'v' }]
        : [{ star: `a${layer + 1}` }, { star: `b${layer + 1}` }];
    };
    const surface = linkExports(entries, specifier => f(`${specifier}.ts`))(f('a0.ts'));
    expect([...surface!.names.keys()]).toEqual(['a', 'b']);
  });
});
