// Deep imports whose names match the barrel's but whose bindings differ: the resolver must leave
// them alone. Each row is a case where the barrel exports a different value under the same name,
// one that a binding id built from declaration file and name alone would merge (the g04-3 review,
// findings 1 to 3). They pass against compiler symbol identity and must keep passing against ids.
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { createMappingImportResolverCore } from './mapping-imports.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';

const LIB = path.resolve('/ws/lib');
const APP = path.resolve('/ws/app/main.ts');
const f = (rel: string) => path.join(LIB, rel);

function resolve(files: Record<string, string>, deep: string): string | null {
  const io = createMemoryIo();
  for (const [file, text] of Object.entries(files)) io.setFile(f(file), text);
  return createMappingImportResolverCore({ [f('index.ts')]: '@org/lib' }, io)(f(deep), APP);
}

describe('a deep import the barrel exports a different binding for', () => {
  // The barrel's X is t.ts's top-level 1; the deep file's X is C's static 2, reached via `export =`.
  it('keeps a class static apart from a top-level binding of the same name', () => {
    const files = {
      'index.ts': `export * from './t'; export * as more from './tgt'; export * as eqns from './eq';`,
      't.ts': `export const X = 1; export class C { static X = 2; }`,
      'eq.ts': `import { C } from './t'; export = C;`,
      'tgt.ts': `export { X } from './eq';`,
    };
    expect(resolve(files, 'tgt.ts')).toBeNull();
  });

  it('keeps a function expando apart from a top-level binding of the same name', () => {
    const files = {
      'index.ts': `export * from './a'; import './x';`,
      'a.ts': `export function f() {} f.helper = 1; export const helper = 2;`,
      'x.ts': `import { f } from './a'; export = f;`,
    };
    expect(resolve(files, 'x.ts')).toBeNull();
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
    expect(resolve(files, 'x.ts')).toBeNull();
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
    expect(resolve(files, 'x.ts')).toBeNull();
  });
});
