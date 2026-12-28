// Names the barrel and a deep file share but whose bindings differ: the ids must differ too, or core
// would rewrite the deep import onto the barrel. Each row is a case where the barrel exports a
// different value under the same name, one that a binding id built from declaration file and name
// alone would merge.
// Each row has a twin below in which the barrel does export the deep file's binding: an analysis that
// declines because it cannot read the shape at all fails the twin, so a false above means "different
// binding", not "gave up".
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { createTypescriptAnalysis } from './analysis.js';
import { createTypescriptNavigator } from './navigator.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';

const LIB = path.resolve('/ws/lib');
const f = (rel: string) => path.join(LIB, rel);

// Whether index.ts exports every name of the deep file as the same binding: core's rewrite test.
function carries(files: Record<string, string>, deep: string): boolean {
  const io = createMemoryIo();
  for (const [file, text] of Object.entries(files)) io.setFile(f(file), text);
  const navigator = createTypescriptNavigator(io, {
    workspaceRoot: LIB,
    aliasSource: null,
    tsConfig: null,
  });
  const scope = { aliases: {} };
  const session = createTypescriptAnalysis(io).session([f('index.ts')], (specifier, fromFile) =>
    navigator.resolve(specifier, fromFile, scope)
  );
  const names = session.exports(f(deep), { complete: true });
  const barrel = session.exports(f('index.ts'), { complete: false });
  return !!names?.size && [...names].every(([name, id]) => barrel?.get(name) === id);
}

describe('a deep file the barrel exports a different binding for', () => {
  // The barrel's X is t.ts's top-level 1; the deep file's X is C's static 2, reached via `export =`.
  it('keeps a class static apart from a top-level binding of the same name', () => {
    const files = {
      'index.ts': `export * from './t'; export * as more from './tgt'; export * as eqns from './eq';`,
      't.ts': `export const X = 1; export class C { static X = 2; }`,
      'eq.ts': `import { C } from './t'; export = C;`,
      'tgt.ts': `export { X } from './eq';`,
    };
    expect(carries(files, 'tgt.ts')).toBe(false);
  });

  it('keeps a function expando apart from a top-level binding of the same name', () => {
    const files = {
      'index.ts': `export * from './a'; import './x';`,
      'a.ts': `export function f() {} f.helper = 1; export const helper = 2;`,
      'x.ts': `import { f } from './a'; export = f;`,
    };
    expect(carries(files, 'x.ts')).toBe(false);
  });

  // Both `value`s are instantiations of the one generic member, so they share its declaration.
  it('keeps two instantiations of a generic property apart', () => {
    const files = {
      'index.ts': `import './x'; export { value } from './b';`,
      'box.d.ts': `export interface Box<T> { value: T }`,
      'a.d.ts': `import type { Box } from './box'; declare const a: Box<number>; export = a;`,
      'b.d.ts': `import type { Box } from './box'; declare const b: Box<string>; export = b;`,
      'x.ts': `export { value } from './a';`,
    };
    expect(carries(files, 'x.ts')).toBe(false);
  });

  it("keeps an ambient module 'foo' apart from a namespace foo in the same file", () => {
    const files = {
      'index.ts': `/// <reference path="./t.d.ts" />
                   import './x';
                   export import c = foo.c;`,
      't.d.ts': `declare module 'foo' { export const c: number; }
                 declare namespace foo { const c: string; }`,
      'x.ts': `/// <reference path="./t.d.ts" />
               export { c } from 'foo';`,
    };
    expect(carries(files, 'x.ts')).toBe(false);
  });
});

describe("the same shapes, when the barrel exports the deep file's own binding", () => {
  // The barrel's X now comes through tgt.ts, so it is C's static 2 on both sides.
  it('carries a class static reached via `export =`', () => {
    const files = {
      'index.ts': `export * as more from './tgt'; export * from './tgt';`,
      't.ts': `export const X = 1; export class C { static X = 2; }`,
      'eq.ts': `import { C } from './t'; export = C;`,
      'tgt.ts': `export { X } from './eq';`,
    };
    expect(carries(files, 'tgt.ts')).toBe(true);
  });

  it('carries a function expando reached via `export =`', () => {
    const files = {
      'index.ts': `export { helper } from './x'; import './x';`,
      'a.ts': `export function f() {} f.helper = 1; export const helper = 2;`,
      'x.ts': `import { f } from './a'; export = f;`,
    };
    expect(carries(files, 'x.ts')).toBe(true);
  });

  it('carries the instantiation of a generic property both sides re-export', () => {
    const files = {
      'index.ts': `import './x'; export { value } from './a';`,
      'box.d.ts': `export interface Box<T> { value: T }`,
      'a.d.ts': `import type { Box } from './box'; declare const a: Box<number>; export = a;`,
      'x.ts': `export { value } from './a';`,
    };
    expect(carries(files, 'x.ts')).toBe(true);
  });

  it("carries an ambient module 'foo' both sides re-export", () => {
    const files = {
      'index.ts': `/// <reference path="./t.d.ts" />
                   import './x';
                   export { c } from 'foo';`,
      't.d.ts': `declare module 'foo' { export const c: number; }
                 declare namespace foo { const c: string; }`,
      'x.ts': `/// <reference path="./t.d.ts" />
               export { c } from 'foo';`,
    };
    expect(carries(files, 'x.ts')).toBe(true);
  });

  // `prototype` has no declarations of its own, yet it is a real binding, not an unresolved one.
  it('carries a `prototype` re-exported from an `export =` class', () => {
    const files = {
      'index.ts': `export * from './x';`,
      'x.ts': `export { prototype } from './eq';`,
      'eq.ts': `class E1 {} export = E1;`,
    };
    expect(carries(files, 'x.ts')).toBe(true);
  });
});

// The shapes core's rewrite rows (mapping-imports.spec.ts) build on, held to the compiler.
describe('what the barrel carries of a deep file', () => {
  const V = { 'x.ts': `export const V = 1;` };
  const own = { 'x.ts': `import { V } from 'pkg'; export { V };` };

  it.each<[string, Record<string, string>]>([
    [
      'a named re-export',
      { ...V, 'index.ts': `export { V } from './mid';`, 'mid.ts': `export * from './x';` },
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
      'an explicit re-export over a star',
      {
        ...V,
        'index.ts': `export * from './a'; export { V } from './x';`,
        'a.ts': `export const V = 2;`,
      },
    ],
    ['an unresolved import, by a star', { ...own, 'index.ts': `export * from './x';` }],
    ['an unresolved import, by name', { ...own, 'index.ts': `export { V } from './x';` }],
    [
      "export { V } from 'pkg'",
      { 'index.ts': `export * from './x';`, 'x.ts': `export { V } from 'pkg';` },
    ],
    [
      "export { default } from 'pkg'",
      { 'index.ts': `export { default } from './x';`, 'x.ts': `export { default } from 'pkg';` },
    ],
    [
      "export * as ns from 'pkg'",
      { 'index.ts': `export * from './x';`, 'x.ts': `export * as ns from 'pkg';` },
    ],
    [
      'a value beside an unresolved type',
      {
        'index.ts': `export * from './x';`,
        'x.ts': `import type { T } from 'pkg'; export { T }; export const v = 1;`,
      },
    ],
  ])('carries it: %s', (_, files) => {
    expect(carries(files, 'x.ts')).toBe(true);
  });

  it.each<[string, Record<string, string>]>([
    ['a renamed re-export', { ...V, 'index.ts': `export { V as W } from './x';` }],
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
      'the name from another file',
      { ...V, 'index.ts': `import './x'; export { V } from './a';`, 'a.ts': `export const V = 2;` },
    ],
    [
      'two stars that disagree',
      {
        ...V,
        'index.ts': `export * from './x'; export * from './a';`,
        'a.ts': `export const V = 2;`,
      },
    ],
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
      'export { V } from another package',
      {
        'index.ts': `import './x'; export { V } from 'other';`,
        'x.ts': `export { V } from 'pkg';`,
      },
    ],
    [
      'export { default } from another package',
      {
        'index.ts': `import './x'; export { default } from 'other';`,
        'x.ts': `export { default } from 'pkg';`,
      },
    ],
    [
      'export * as ns from another package',
      {
        'index.ts': `import './x'; export * as ns from 'other';`,
        'x.ts': `export * as ns from 'pkg';`,
      },
    ],
    [
      'two stars publishing one package name',
      {
        'index.ts': `import './x'; export { A } from './a'; export { B } from './b';`,
        'x.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export { V } from 'pkg'; export class A {}`,
        'b.ts': `export { V } from 'pkg'; export class B {}`,
      },
    ],
    [
      'two stars whose files import one package name',
      {
        'index.ts': `import './x'; export { A } from './a'; export { B } from './b';`,
        'x.ts': `export * from './a'; export * from './b';`,
        'a.ts': `import { V } from 'pkg'; export { V }; export class A {}`,
        'b.ts': `import { V } from 'pkg'; export { V }; export class B {}`,
      },
    ],
  ])('does not carry it: %s', (_, files) => {
    expect(carries(files, 'x.ts')).toBe(false);
  });
});
