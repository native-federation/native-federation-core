import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { createTypescriptAnalysis } from './analysis.js';
import { createTypescriptNavigator } from './navigator.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { AliasMap } from '../domain/core/providers.contract.js';

const ROOT = path.resolve('/lib');
const f = (p: string) => path.join(ROOT, p);

// A session over the navigator's resolve, bound to `aliases` the way core binds it.
function sessionOf(io: MemoryIo, roots: string[], aliases: AliasMap = {}) {
  const navigator = createTypescriptNavigator(io, {
    workspaceRoot: ROOT,
    aliasSource: null,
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

// Moved from mapping-imports.spec.ts (mappingExportNames), contract/03 PR b2.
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

  it('returns nothing for a file that cannot be read', () => {
    expect(exportNames(createMemoryIo(), f('missing.ts'))).toEqual([]);
  });
});
