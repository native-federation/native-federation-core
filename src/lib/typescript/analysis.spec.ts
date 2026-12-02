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
