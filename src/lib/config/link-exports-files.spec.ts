// What a file exports once core follows its names: the list itself, and what a save changes. Whether a
// barrel carries a file is in link-exports.spec.ts.
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { standInAnalyzer } from './__test-helpers__/stand-in-analyzer.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { AliasMap } from '../domain/core/analyzer.contract.js';
import { linkExports } from './link-exports.js';

const ROOT = path.resolve('/lib');
const f = (p: string) => path.join(ROOT, p);

type Files = Record<string, string>;

const ioOf = (files: Files) => {
  const io = createMemoryIo();
  for (const [file, text] of Object.entries(files)) io.setFile(f(file), text);
  return io;
};

// The surface of a file, by its name.
function linked(files: Files, aliases: AliasMap = {}) {
  const analyzer = standInAnalyzer(ioOf(files));
  const surfaceOf = linkExports(analyzer.exports, analyzer.resolver(aliases));
  return (file: string) => surfaceOf(f(file));
}

const read = (surface: ReturnType<ReturnType<typeof linked>>) =>
  surface && { names: [...surface.names.keys()].sort(), complete: surface.complete };

describe('linkExports: the names of a file', () => {
  it.each<[string, Files, string[]]>([
    [
      'stars of stars',
      {
        'index.ts': `export * from './mod';`,
        'mod.ts': `export * from './leaf'; export class Mod {}`,
        'leaf.ts': `export class Leaf {}`,
      },
      ['Leaf', 'Mod'],
    ],
    [
      'a renamed export, by its new name',
      {
        'index.ts': `export { Badge as PublicBadge } from './badge';`,
        'badge.ts': `export class Badge {}`,
      },
      ['PublicBadge'],
    ],
    [
      'a namespace, without what it holds',
      { 'index.ts': `export * as utils from './utils';`, 'utils.ts': `export const helper = 1;` },
      ['utils'],
    ],
    [
      'two files that star each other',
      {
        'index.ts': `export * from './b'; export class A {}`,
        'b.ts': `export * from './index'; export class B {}`,
      },
      ['A', 'B'],
    ],
    [
      'two files that name each other, without the name',
      {
        'index.ts': `export { x } from './b'; export class A {}`,
        'b.ts': `export { x } from './index';`,
      },
      ['A'],
    ],
    [
      'two stars that disagree, without the name',
      {
        'index.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export class Dup {} export class OnlyA {}`,
        'b.ts': `export class Dup {} export class OnlyB {}`,
      },
      ['OnlyA', 'OnlyB'],
    ],
    [
      'two stars that lead to one file',
      {
        'index.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export * from './shared';`,
        'b.ts': `export * from './shared';`,
        'shared.ts': `export class Shared {}`,
      },
      ['Shared'],
    ],
    [
      'nothing only `export type *` reaches',
      {
        'index.ts': `export type * from './types'; export * from './mid'; export * from './both';
                     export { Explicit } from './types';`,
        'mid.ts': `export type * from './types'; export const mid = 1;`,
        'both.ts': `export { Starred } from './types'; export class Clash {}`,
        'types.ts': `export class Gone {} export class Explicit {} export class Starred {}
                     export class Clash {}`,
      },
      ['Clash', 'Explicit', 'Starred', 'mid'],
    ],
    [
      'no type',
      {
        'index.ts': `export interface Props {}
                     export type Alias = string;
                     export type { Gone } from './other';
                     export { type AlsoGone, Kept } from './other';`,
        'other.ts': `export class Kept {} export class AlsoGone {}`,
      },
      ['Kept'],
    ],
    [
      'its own value, over that of a star, and a type over a type',
      {
        'index.ts': `export * from './a'; export const K = 1; export type T = 1;`,
        'a.ts': `export const K = 2; export type T = 2; export const a = 1;`,
      },
      ['K', 'a'],
    ],
    [
      'two stars that only differ in their default',
      {
        'index.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export const a = 1; export default class {}`,
        'b.ts': `export const b = 1; export default interface D {}`,
      },
      ['a', 'b'],
    ],
    [
      'a default type of its own over the default value of a star',
      {
        'index.ts': `export * from './a'; export default interface D {}`,
        'a.ts': `export const a = 1; export default class {}`,
      },
      ['a'],
    ],
  ])('lists %s', (_, files, names) => {
    expect(read(linked(files)('index.ts'))).toEqual({ names, complete: true });
  });

  it('follows an alias, and nothing without it', () => {
    const files = {
      'ui/index.ts': `export * from '@org/core'; export class Ui {}`,
      'core/index.ts': `export class Core {}`,
    };
    const aliases = { '@org/core': [f('core/index.ts')] };
    expect(read(linked(files)('ui/index.ts'))).toEqual({ names: ['Ui'], complete: false });
    const names = ['Core', 'Ui'];
    expect(read(linked(files, aliases)('ui/index.ts'))).toEqual({ names, complete: true });
  });
});

describe('linkExports: a star it cannot list', () => {
  // A bundle lists none of these names, or only with some bundlers.
  it.each<[string, string, Files]>([
    [
      'a package, also with its types installed',
      'pkg',
      {
        'node_modules/pkg/package.json': JSON.stringify({ name: 'pkg', types: 'i.d.ts' }),
        'node_modules/pkg/i.d.ts': `export declare class P {}`,
      },
    ],
    ['CommonJS', './legacy.js', { 'legacy.js': `exports.x = 'v';` }],
    ['`export =`', './eq', { 'eq.ts': `const eq = { x: 'v' }; export = eq;` }],
    ['JSON', './data.json', { 'data.json': `{ "x": "v" }` }],
  ])('is not complete with a star of %s, here or below', (_, specifier, files) => {
    const surfaceOf = linked({
      'index.ts': `export * from './mid';`,
      'mid.ts': `export * from '${specifier}'; export class Own {}`,
      ...files,
    });
    for (const file of ['index.ts', 'mid.ts']) {
      expect(read(surfaceOf(file))).toEqual({ names: ['Own'], complete: false });
    }
  });

  it.each([
    ['before', `export * from './legacy.js'; export * from './x';`, ['x']],
    ['after', `export * from './x'; export * from './legacy.js';`, ['x']],
    ['in a file before', `export * from './mid'; export * from './x';`, ['x']],
    ['beside it in a nested file', `export * from './both';`, ['x']],
    [
      'before two stars that disagree',
      `export * from './legacy.js'; export * from './x'; export * from './y';`,
      [],
    ],
  ])('keeps a name one star lists, with one of CommonJS %s', (_, text, names) => {
    const surfaceOf = linked({
      'index.ts': `import './x'; ${text}`,
      'both.ts': `export * from './legacy.js'; export * from './x';`,
      'mid.ts': `export * from './legacy.js';`,
      'x.ts': `export { x } from './legacy.js';`,
      'y.ts': `export const x = 2;`,
      'legacy.js': `exports.x = 'v'; exports.hidden = 1;`,
    });
    const surface = surfaceOf('index.ts')!;
    expect(read(surface)).toEqual({ names, complete: false });
    const own = surfaceOf('x.ts')!.names.get('x');
    for (const name of names) expect(surface.names.get(name)).toBe(own);
  });
});

// The compiled file has no type, so it does export the value, while TypeScript says it does not.
describe('linkExports: a type and a value of one name', () => {
  const FILES = {
    'nested.ts': `export * from './vals'; export type K = 1;`,
    'types.ts': `export type K = 1;`,
    'vals.ts': `export const K = 'k'; export const v = 1;`,
  };

  it.each<[string, Files]>([
    ['its own type', { 'index.ts': `export * from './vals'; export type K = 1;` }],
    [
      'a type it imports',
      {
        'index.ts': `import type { K } from './types'; export type { K }; export * from './vals';`,
      },
    ],
    [
      'the type of another star',
      { 'index.ts': `export * from './types'; export * from './vals';` },
    ],
    [
      'the type of a later star',
      { 'index.ts': `export * from './vals'; export * from './types';` },
    ],
    ['a type in a file it stars', { 'index.ts': `export * from './nested';` }],
    // mid.ts settles K for itself only: through nested.ts the barrel still has the clash.
    [
      'a type on one of two paths',
      {
        'index.ts': `export * from './mid'; export * from './nested';`,
        'mid.ts': `export * from './nested'; export { K } from './vals';`,
      },
    ],
  ])('is not complete where %s hides the value of a star', (_, files) => {
    const surface = linked({ ...FILES, ...files })('index.ts');
    expect(read(surface)).toEqual({ names: ['v'], complete: false });
  });

  it.each<[string, Files]>([
    [
      'of two stars',
      {
        'index.ts': `export * from './types'; export * from './vals'; export { K } from './vals';`,
      },
    ],
    ['in a file it stars', { 'index.ts': `export * from './nested'; export { K } from './vals';` }],
    [
      'two stars down',
      {
        'index.ts': `export * from './mid'; export { K } from './vals';`,
        'mid.ts': `export * from './nested';`,
      },
    ],
    [
      'where the file between settles it',
      {
        'index.ts': `export * from './mid';`,
        'mid.ts': `export * from './nested'; export { K } from './vals';`,
      },
    ],
  ])('lists every export where a value of its own settles a clash %s', (_, files) => {
    const surfaceOf = linked({ ...FILES, ...files });
    const surface = surfaceOf('index.ts')!;
    expect(read(surface)).toEqual({ names: ['K', 'v'], complete: true });
    expect(surface.names.get('K')).toBe(surfaceOf('vals.ts')!.names.get('K'));
  });
});

describe('linkExports: bindings', () => {
  it('gives a value one id under each of its names', () => {
    const surfaceOf = linked({
      'index.ts': `export * from './mid'; export { Renamed as Badge } from './mid';
                   export { default as D, default } from './d';`,
      'mid.ts': `export { Badge as Renamed } from './badge';`,
      'badge.ts': `export class Badge {}`,
      'd.ts': `export default class {}`,
    });
    const names = surfaceOf('index.ts')!.names;
    const badge = surfaceOf('badge.ts')!.names.get('Badge');
    expect([names.get('Badge'), names.get('Renamed')]).toEqual([badge, badge]);
    const byDefault = surfaceOf('d.ts')!.names.get('default');
    expect([names.get('D'), names.get('default')]).toEqual([byDefault, byDefault]);
  });

  // Rare: a compiler accepts `export =` and these only where the output is CommonJS.
  it.each<[string, Record<string, string>, boolean]>([
    [
      'a function property and a top-level value of one name',
      {
        'index.ts': `export * from './a'; import './x';`,
        'a.ts': `export function f() {} f.helper = 1; export const helper = 2;`,
        'x.ts': `import { f } from './a'; export = f;`,
      },
      false,
    ],
    [
      'a function property by name, since `export =` cannot be listed',
      {
        'index.ts': `export { helper } from './x'; import './x';`,
        'a.ts': `export function f() {} f.helper = 1;`,
        'x.ts': `import { f } from './a'; export = f;`,
      },
      false,
    ],
    [
      'the prototype of an `export =` class, through one file',
      {
        'index.ts': `export * from './x';`,
        'x.ts': `export { prototype } from './eq';`,
        'eq.ts': `class E1 {} export = E1;`,
      },
      true,
    ],
    [
      'an ambient module, which resolves to no file, taken twice',
      {
        'index.ts': `/// <reference path="./t.d.ts" />
                     import './x'; export { c } from 'foo';`,
        't.d.ts': `declare module 'foo' { export const c: number; }`,
        'x.ts': `/// <reference path="./t.d.ts" />
                 export { c } from 'foo';`,
      },
      false,
    ],
    [
      'an ambient module and a namespace of one name',
      {
        'index.ts': `/// <reference path="./t.d.ts" />
                     import './x'; export import c = foo.c;`,
        't.d.ts': `declare module 'foo' { export const c: number; }
                   declare namespace foo { const c: string; }`,
        'x.ts': `/// <reference path="./t.d.ts" />
                 export { c } from 'foo';`,
      },
      false,
    ],
  ])('takes for one binding, or not: %s', (_, files, same) => {
    const surfaceOf = linked(files);
    const [target, barrel] = [surfaceOf('x.ts'), surfaceOf('index.ts')!];
    const carried =
      !!target?.complete && [...target.names].every(([n, id]) => barrel.names.get(n) === id);
    expect(carried).toBe(same);
  });
});

// What core does on a save: the analyzer stays, the linker and the resolver are new.
describe('linkExports: after a save', () => {
  const reopened = (files: Files) => {
    const io = ioOf(files);
    const analyzer = standInAnalyzer(io);
    const namesOf = (file: string) => {
      const surface = linkExports(analyzer.exports, analyzer.resolver({}))(f(file));
      return surface && [...surface.names.keys()];
    };
    return { io, namesOf };
  };

  it('answers for an edited file behind an unchanged barrel', () => {
    const { io, namesOf } = reopened({
      'index.ts': `export * from './badge';`,
      'badge.ts': `export class Badge {}`,
    });
    expect(namesOf('index.ts')).toEqual(['Badge']);
    io.setFile(f('badge.ts'), `export class Badge {} export class Extra {}`);
    expect(namesOf('index.ts')).toEqual(['Badge', 'Extra']);
  });

  it('forgets a deleted file, and with it the clash it caused', () => {
    const { io, namesOf } = reopened({
      'index.ts': `export * from './a'; export * from './b';`,
      'a.ts': `export class X {}`,
      'b.ts': `export class X {}`,
    });
    expect(namesOf('index.ts')).toEqual([]);
    io.remove(f('b.ts'));
    expect(namesOf('index.ts')).toEqual(['X']);
  });

  it('follows a file that now comes before the folder an import named', () => {
    const { io, namesOf } = reopened({
      'index.ts': `export * from './x';`,
      'x/index.ts': `export class A {}`,
    });
    expect(namesOf('index.ts')).toEqual(['A']);
    io.setFile(f('x.ts'), `export class B {}`);
    expect(namesOf('index.ts')).toEqual(['B']);
  });
});
