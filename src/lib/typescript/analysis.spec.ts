import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { createTypescriptAnalysis } from './analysis.js';
import { createTypescriptNavigator } from './navigator.js';
import { countingParse } from './__test-helpers__/typescript-providers.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { AliasMap } from '../domain/core/providers.contract.js';

const ROOT = path.resolve('/lib');
const f = (p: string) => path.join(ROOT, p);

// A session over the navigator's resolve, bound to `aliases` the way core binds it.
function sessionOf(io: MemoryIo, roots: string[], aliases: AliasMap = {}) {
  const navigator = createTypescriptNavigator(io, {
    workspaceRoot: ROOT,
    tsConfig: null,
  });
  return createTypescriptAnalysis(io).session(roots.map(f), (specifier, fromFile) =>
    navigator.resolve(specifier, fromFile, { aliases })
  );
}

const names = (surface: ReadonlyMap<string, string> | null) => surface && [...surface.keys()];

const exportNames = (io: MemoryIo, file: string) =>
  [
    ...(sessionOf(io, [path.relative(ROOT, file)])
      .exports(file, { complete: false })
      ?.keys() ?? []),
  ].sort();

describe('createTypescriptAnalysis', () => {
  it("declines `export * from '<package>'`, even with the package's .d.ts installed", () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from 'pkg'; export class Own {}`)
      .setFile(f('node_modules/pkg/package.json'), JSON.stringify({ name: 'pkg', types: 'i.d.ts' }))
      .setFile(f('node_modules/pkg/i.d.ts'), `export declare class P {}`);
    const session = sessionOf(io, ['index.ts']);
    expect(session.exports(f('index.ts'), { complete: true })).toBeNull();
    expect(names(session.exports(f('index.ts'), { complete: false }))).toEqual(['Own']);
  });

  it('declines a file it cannot parse, whose later exports are silently dropped', () => {
    const io = createMemoryIo().setFile(
      f('broken.ts'),
      `export class Own {} @@@ !!! export class Hidden {}`
    );
    const session = sessionOf(io, ['broken.ts']);
    expect(session.exports(f('broken.ts'), { complete: true })).toBeNull();
  });

  it('resolves only through the resolve it is given', () => {
    const io = createMemoryIo()
      .setFile(f('ui/index.ts'), `export * from '@org/core';`)
      .setFile(f('core/index.ts'), `export class Core {}`);
    const unbound = sessionOf(io, ['ui/index.ts']);
    const bound = sessionOf(io, ['ui/index.ts'], { '@org/core': [f('core/index.ts')] });
    expect(unbound.exports(f('ui/index.ts'), { complete: true })).toBeNull();
    expect(names(bound.exports(f('ui/index.ts'), { complete: true }))).toEqual(['Core']);
  });
});

describe('a partial surface: the names a file exports', () => {
  it('collects value declarations carrying an export modifier', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `export class A {}
       export function b() {}
       export const c = 1;
       export enum D {}
       class Hidden {}`
    );
    expect(exportNames(io, f('a.ts'))).toEqual(['A', 'D', 'b', 'c']);
  });

  it('skips types, which are erased and would resolve to undefined after a rewrite', () => {
    const io = createMemoryIo()
      .setFile(
        f('a.ts'),
        `export interface Props {}
       export type Alias = string;
       export type { Gone } from './other';
       export { type AlsoGone, Kept } from './other';`
      )
      // Real, so the walk can read where `Kept` comes from; a re-export it cannot resolve is
      // dropped rather than credited to this file.
      .setFile(f('other.ts'), `export class Kept {} export class AlsoGone {}`);
    expect(exportNames(io, f('a.ts'))).toEqual(['Kept']);
  });

  it('leaves out what only `export type *` reaches, which the compiled file does not export', () => {
    const io = createMemoryIo()
      .setFile(
        f('index.ts'),
        `export type * from './types';
         export * from './mid';
         export * from './both';
         export { Explicit } from './types';`
      )
      .setFile(f('mid.ts'), `export type * from './types'; export const mid = 1;`)
      .setFile(f('both.ts'), `export { Starred } from './types'; export class Clash {}`)
      .setFile(
        f('types.ts'),
        `export class Gone {} export class Explicit {} export class Starred {} export class Clash {}`
      );
    expect(exportNames(io, f('index.ts'))).toEqual(['Clash', 'Explicit', 'Starred', 'mid']);
  });

  it('follows `export * from` transitively', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './mod';`)
      .setFile(f('mod.ts'), `export * from './leaf'; export class Mod {}`)
      .setFile(f('leaf.ts'), `export class Leaf {}`);
    expect(exportNames(io, f('index.ts'))).toEqual(['Leaf', 'Mod']);
  });

  it('records the local name of a renaming re-export, not the original', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export { Badge as PublicBadge } from './badge';`)
      .setFile(f('badge.ts'), `export class Badge {}`);
    expect(exportNames(io, f('index.ts'))).toEqual(['PublicBadge']);
  });

  it('names a namespace re-export once and does not inline its contents', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * as utils from './utils';`)
      .setFile(f('utils.ts'), `export const helper = 1;`);
    expect(exportNames(io, f('index.ts'))).toEqual(['utils']);
  });

  it('reports a default export under the name a namespace access would use', () => {
    const io = createMemoryIo().setFile(f('a.ts'), `export default class A {}`);
    expect(exportNames(io, f('a.ts'))).toEqual(['default']);
  });

  it('reports `export default` applied to an expression rather than a declaration', () => {
    const io = createMemoryIo().setFile(f('a.ts'), `const a = 1; export default a;`);
    expect(exportNames(io, f('a.ts'))).toEqual(['default']);
  });

  // ES `export *` re-exports every name except `default`, so counting one here would claim a
  // binding the entry point does not have.
  it('does not carry a default export through `export *`', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './badge';`)
      .setFile(f('badge.ts'), `export default class Badge {}`);
    expect(exportNames(io, f('index.ts'))).toEqual([]);
  });

  it('names every binding of a destructured export', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `export const { a, b: renamed } = obj;
       export const [c] = arr;`
    );
    expect(exportNames(io, f('a.ts'))).toEqual(['a', 'c', 'renamed']);
  });

  it('names an `export import` alias', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `import * as ns from './ns';
       export import Alias = ns.Thing;`
    );
    expect(exportNames(io, f('a.ts'))).toEqual(['Alias']);
  });

  // Both node and tsc exhaust the file extensions before falling back to a directory index.
  it('resolves a re-export to a sibling file before a directory index of the same name', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './thing';`)
      .setFile(f('thing.js'), `export class FromFile {}`)
      .setFile(f('thing/index.ts'), `export class FromDir {}`);
    expect(exportNames(io, f('index.ts'))).toEqual(['FromFile']);
  });

  it('resolves a re-export to a directory index file', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './feature';`)
      .setFile(f('feature/index.ts'), `export class Feature {}`);
    expect(exportNames(io, f('index.ts'))).toEqual(['Feature']);
  });

  it('under-reports rather than guessing at a bare re-export', () => {
    const io = createMemoryIo().setFile(
      f('index.ts'),
      `export * from '@angular/core';
       export class Own {}`
    );
    expect(exportNames(io, f('index.ts'))).toEqual(['Own']);
  });

  it('terminates on a re-export cycle', () => {
    const io = createMemoryIo()
      .setFile(f('a.ts'), `export * from './b'; export class A {}`)
      .setFile(f('b.ts'), `export * from './a'; export class B {}`);
    expect(exportNames(io, f('a.ts'))).toEqual(['A', 'B']);
  });

  // TypeScript resolves the circular alias to its unknown symbol too, which must not read as an
  // unresolved import and slip into the surface as a value.
  it('drops a name whose named re-exports form a cycle', () => {
    const io = createMemoryIo()
      .setFile(f('a.ts'), `export { x } from './b'; export class A {}`)
      .setFile(f('b.ts'), `export { x } from './a';`);
    expect(exportNames(io, f('a.ts'))).toEqual(['A']);
  });

  // TypeScript exports neither binding when two `export *` branches carry the same name.
  it('drops a name two star re-exports disagree on', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './a'; export * from './b';`)
      .setFile(f('a.ts'), `export class Dup {} export class OnlyA {}`)
      .setFile(f('b.ts'), `export class Dup {} export class OnlyB {}`);
    expect(exportNames(io, f('index.ts'))).toEqual(['OnlyA', 'OnlyB']);
  });

  // The same file arriving through two branches is not a disagreement.
  it('keeps a name two star re-exports agree on', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './a'; export * from './b';`)
      .setFile(f('a.ts'), `export * from './shared';`)
      .setFile(f('b.ts'), `export * from './shared';`)
      .setFile(f('shared.ts'), `export class Shared {}`);
    expect(exportNames(io, f('index.ts'))).toEqual(['Shared']);
  });

  it('returns nothing for a missing file', () => {
    expect(exportNames(createMemoryIo(), f('missing.ts'))).toEqual([]);
  });

  it('gives null for a file that vanishes between the check and the read', () => {
    const io = createMemoryIo().setFile(f('gone.ts'), `export class Gone {}`);
    io.readText = () => {
      throw Object.assign(new Error('vanished'), { code: 'ENOENT' });
    };
    expect(sessionOf(io, ['gone.ts']).exports(f('gone.ts'), { complete: false })).toBeNull();
  });

  it('throws while a file cannot be read, naming it, and answers once it can', () => {
    const io = createMemoryIo().setFile(f('a.ts'), `export class A {}`);
    const readText = io.readText;
    const session = sessionOf(io, ['a.ts']);
    io.readText = () => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    };
    const exported = () => names(session.exports(f('a.ts'), { complete: true }));
    expect(exported).toThrow(`Could not read ${f('a.ts')}: EACCES`);

    io.readText = readText;
    expect(exported()).toEqual(['A']);
  });
});

// One provider instance serves every session the resolver opens, across reset() and across the
// further resolvers fb.createMappingImportResolver() makes; a session builds its program on the
// files the instance's last program parsed and bound, wherever their text is unchanged.
describe('parsed files shared across sessions', () => {
  // The two-live-session rows: the first session asks about index.ts only, so its checker has not
  // resolved mid.ts's imports when the second program is built; mid.ts reaches x/index.ts through
  // a relative import and b/index.ts through an alias.
  const lib = () =>
    createMemoryIo()
      .setFile(f('index.ts'), `export * from './a';`)
      .setFile(f('a.ts'), `export class A {}`)
      .setFile(f('mid.ts'), `export * from './x'; export { B } from '@lib/b';`)
      .setFile(f('x/index.ts'), `export const x = 1;`)
      .setFile(f('b/index.ts'), `export class B {}`);
  const LIB_ALIASES = { '@lib/b': [f('b/index.ts')] };
  const LIB_ROOTS = ['index.ts', 'mid.ts'];

  // One provider instance whose parses are counted per file, its sessions bound to `aliases`.
  function countingAnalysis(io: MemoryIo, aliases: AliasMap = {}) {
    const { parse, parsed, total } = countingParse();
    const navigator = createTypescriptNavigator(io, {
      workspaceRoot: ROOT,
      tsConfig: null,
    });
    const analysis = createTypescriptAnalysis(io, parse);
    return {
      open: (roots: string[]) =>
        analysis.session(roots.map(f), (specifier, fromFile) =>
          navigator.resolve(specifier, fromFile, { aliases })
        ),
      parsed: (file: string) => parsed(f(file)),
      total,
    };
  }

  const complete = { complete: true };
  const partial = { complete: false };

  it('parses an unchanged file once, and an edited one again', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './badge';`)
      .setFile(f('badge.ts'), `export class Badge {}`);
    const { open, parsed } = countingAnalysis(io);
    expect(names(open(['index.ts']).exports(f('index.ts'), complete))).toEqual(['Badge']);

    io.setFile(f('badge.ts'), `export class Badge {} export class Extra {}`);
    expect(names(open(['index.ts']).exports(f('index.ts'), complete))).toEqual(['Badge', 'Extra']);
    expect(parsed('index.ts')).toBe(1);
    expect(parsed('badge.ts')).toBe(2);
  });

  // A resolver opens a session per build, and a build whose lookups never need a surface asks it
  // nothing: such a session builds no program and must leave the parsed files as they are.
  it('keeps the parsed files through sessions that ask nothing', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './badge';`)
      .setFile(f('badge.ts'), `export class Badge {}`);
    const { open, parsed } = countingAnalysis(io);
    open(['index.ts']).exports(f('index.ts'), complete);

    open(['index.ts']);
    open(['other.ts']);

    expect(names(open(['index.ts']).exports(f('index.ts'), complete))).toEqual(['Badge']);
    expect(parsed('index.ts')).toBe(1);
    expect(parsed('badge.ts')).toBe(1);
  });

  // The reused barrel's re-exports must resolve into the freshly parsed files, through a star and
  // through a named re-export: both edits flip the target from not carried to carried.
  it('answers for an edited file reached from an unchanged barrel', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './a'; export { B } from './b';`)
      // `export *` does not carry a default, so a.ts publishes a name the barrel lacks.
      .setFile(f('a.ts'), `export class A {} export default class D {}`)
      .setFile(f('b.ts'), `export class B {} export class C {}`);
    const { open, parsed } = countingAnalysis(io);
    // Every name of the target's complete surface bound to the same binding in the entry's.
    const carried = (target: string) => {
      const session = open(['index.ts']);
      const entry = session.exports(f('index.ts'), partial)!;
      const surface = session.exports(f(target), complete)!;
      return [...surface].every(([name, id]) => entry.get(name) === id);
    };
    expect(carried('a.ts')).toBe(false);
    expect(carried('b.ts')).toBe(false);

    io.setFile(f('a.ts'), `export class A {}`).setFile(f('b.ts'), `export class B {}`);

    expect(carried('a.ts')).toBe(true);
    expect(carried('b.ts')).toBe(true);
    expect(parsed('index.ts')).toBe(1);
    expect(parsed('a.ts')).toBe(2);
    expect(parsed('b.ts')).toBe(2);
  });

  it('answers for a file that failed to parse once it is fixed', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `export class Own {} @@@ !!! export class Hidden {}`
    );
    const { open } = countingAnalysis(io);
    expect(open(['a.ts']).exports(f('a.ts'), complete)).toBeNull();

    io.setFile(f('a.ts'), `export class Own {}`);
    expect(names(open(['a.ts']).exports(f('a.ts'), complete))).toEqual(['Own']);
  });

  // Two stars carrying `X` from different files make it ambiguous; a stale copy of the deleted
  // b.ts would keep the ambiguity alive.
  it('drops a deleted file', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './a'; export * from './b';`)
      .setFile(f('a.ts'), `export class X {}`)
      .setFile(f('b.ts'), `export class X {}`);
    const { open } = countingAnalysis(io);
    expect(names(open(['index.ts']).exports(f('index.ts'), partial))).toEqual([]);

    // Partial, since the star at the deleted file no longer resolves.
    io.remove(f('b.ts'));
    expect(names(open(['index.ts']).exports(f('index.ts'), partial))).toEqual(['X']);
  });

  // Not a reuse case: the reused barrel's import must resolve anew, which caching module
  // resolution, or passing the last program as an old program, would break.
  it('picks up a file that now shadows the directory index an import resolved to', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `export * from './x';`)
      .setFile(f('x/index.ts'), `export class A {}`);
    const { open, parsed } = countingAnalysis(io);
    expect(names(open(['index.ts']).exports(f('index.ts'), complete))).toEqual(['A']);

    io.setFile(f('x.ts'), `export class B {}`);
    expect(names(open(['index.ts']).exports(f('index.ts'), complete))).toEqual(['B']);
    expect(parsed('index.ts')).toBe(1);
  });

  // TS 5.0-5.2 keep module resolutions on the SourceFile, and a reused file declaring an ambient
  // module gets its stale ones back: here x/index.ts instead of the x.ts that now shadows it. Only
  // fails on the TypeScript floor (CI's second run) if such files are reused; 5.3+ is unaffected.
  it('re-resolves an ambient module whose target is now shadowed', () => {
    const io = createMemoryIo()
      .setFile(f('index.ts'), `/// <reference path="./amb.d.ts" />\nexport * from 'amb';`)
      .setFile(f('amb.d.ts'), `declare module 'amb' { export * from '@x/lib'; }`)
      .setFile(f('x/index.ts'), `export const a = 1;`);
    const { open, parsed } = countingAnalysis(io, { '@x/lib': [f('x')] });
    const roots = ['index.ts', 'amb.d.ts'];
    expect(names(open(roots).exports(f('index.ts'), partial))).toEqual(['a']);

    io.setFile(f('x.ts'), `export const b = 2;`);
    expect(names(open(roots).exports(f('index.ts'), partial))).toEqual(['b']);
    expect(parsed('amb.d.ts')).toBe(2);
    expect(parsed('index.ts')).toBe(1);
  });

  // Two resolvers over one provider can hold live sessions at once, sharing SourceFiles; harmless
  // while both resolve the same way, which core guarantees. mid.ts is first asked after the second
  // program is built, so the first session reads what that program left on it. Edits: next row.
  it('lets two live sessions share files without disturbing each other', () => {
    const io = lib();
    const { open, total } = countingAnalysis(io, LIB_ALIASES);

    const first = open(LIB_ROOTS);
    expect(names(first.exports(f('index.ts'), complete))).toEqual(['A']);
    const parsedFirst = total();

    const second = open(LIB_ROOTS);
    for (const file of ['index.ts', 'mid.ts', 'x/index.ts', 'b/index.ts']) {
      second.exports(f(file), complete);
      second.exports(f(file), partial);
    }
    expect(total()).toBe(parsedFirst);

    const mid = first.exports(f('mid.ts'), partial)!;
    expect(names(mid)).toEqual(['B', 'x']);
    expect(mid.get('x')).toBe(first.exports(f('x/index.ts'), complete)!.get('x'));
    expect(mid.get('B')).toBe(first.exports(f('b/index.ts'), complete)!.get('B'));
  });

  // The accepted cost of sharing: an edit lands between the two programs, and the second program
  // writes its resolution of mid.ts's `./x` (now x.ts) onto the shared mid.ts. On TS 5.0-5.2 the
  // first session's checker reads it, finds a file outside its own program and treats the import
  // as unresolved, answering with fewer names (here B without x). TS 5.3+ keeps resolutions on the
  // program, so the first session answers from its own snapshot. Either way it never answers with
  // names its own program lacks (y), and the next reset() opens a session on the current disk.
  // Observed: ['B'] on 5.0.4 and 5.2.2, ['B', 'x'] on 5.3.3 and 6.0.3.
  it('answers with no more than its own program has once an edit lands between two live sessions', () => {
    const io = lib();
    const { open } = countingAnalysis(io, LIB_ALIASES);

    const first = open(LIB_ROOTS);
    expect(names(first.exports(f('index.ts'), complete))).toEqual(['A']);

    io.setFile(f('x.ts'), `export const y = 2;`);
    open(LIB_ROOTS).exports(f('index.ts'), complete);

    const late = first.exports(f('mid.ts'), partial);
    expect([['B'], ['B', 'x']]).toContainEqual(names(late));
  });
});
