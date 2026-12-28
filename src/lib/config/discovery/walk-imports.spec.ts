import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { packagesOf, walkImports, type WalkedImports } from './walk-imports.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import type { ImportEdge, ModuleNavigator } from '../../domain/core/providers.contract.js';

const ROOT = path.resolve('/proj');
const f = (rel: string) => path.join(ROOT, rel);

describe('walkImports', () => {
  const edge = (specifier: string, file: string | null, kind: ImportEdge['kind'] = 'value') => ({
    specifier,
    file: file && f(file),
    kind,
  });

  // A navigator answering from a table; every listed file exists.
  function walk(table: Record<string, ImportEdge[]>, roots: string[]) {
    const io = createMemoryIo();
    for (const file of Object.keys(table)) io.setFile(f(file), '');
    const navigator: ModuleNavigator = {
      aliases: () => ({}),
      resolve: () => null,
      imports: file => table[path.relative(ROOT, file).split(path.sep).join('/')] ?? [],
    };
    return walkImports(io, navigator, roots.map(f), { aliases: {} });
  }

  const order = (walked: WalkedImports) =>
    [...walked.keys()].map(file => path.relative(ROOT, file).split(path.sep).join('/'));

  // The normalize loop seeds the walk again with what the last round published.
  it('extends a given walk, reading only the files it does not hold', () => {
    const table = {
      'main.ts': [edge('./shared', 'shared.ts')],
      'shared.ts': [],
      'seed.ts': [edge('./shared', 'shared.ts'), edge('./b', 'b.ts')],
      'b.ts': [],
    };
    const io = createMemoryIo();
    for (const file of Object.keys(table)) io.setFile(f(file), '');
    const read: string[] = [];
    const navigator: ModuleNavigator = {
      aliases: () => ({}),
      resolve: () => null,
      imports: file => {
        const name = path.relative(ROOT, file).split(path.sep).join('/');
        read.push(name);
        return table[name as keyof typeof table] ?? [];
      },
    };
    const walked = new Map<string, readonly ImportEdge[]>();

    walkImports(io, navigator, [f('main.ts')], { aliases: {} }, walked);
    const extended = walkImports(
      io,
      navigator,
      [f('main.ts'), f('seed.ts')],
      { aliases: {} },
      walked
    );

    expect(extended).toBe(walked);
    expect(order(extended)).toEqual(['main.ts', 'shared.ts', 'seed.ts', 'b.ts']);
    expect(read).toEqual(['main.ts', 'shared.ts', 'seed.ts', 'b.ts']);
  });

  it('visits depth first, roots and edges in order, each file once', () => {
    const table = {
      'main.ts': [edge('./a', 'a.ts'), edge('./shared', 'shared.ts')],
      'a.ts': [edge('./deep', 'deep.ts')],
      'deep.ts': [],
      'shared.ts': [],
      'other.ts': [edge('./shared', 'shared.ts'), edge('./b', 'b.ts')],
      'b.ts': [],
    };
    expect(order(walk(table, ['main.ts', 'other.ts']))).toEqual([
      'main.ts',
      'a.ts',
      'deep.ts',
      'shared.ts',
      'other.ts',
      'b.ts',
    ]);
    expect(order(walk(table, ['other.ts', 'main.ts']))).toEqual([
      'other.ts',
      'shared.ts',
      'b.ts',
      'main.ts',
      'a.ts',
      'deep.ts',
    ]);
  });

  it('D39: follows value edges only, never a type or an asset edge', () => {
    const table = {
      'main.ts': [
        edge('./types', 'types.ts', 'type'),
        edge('./data.json', 'data.json', 'asset'),
        edge('./value', 'value.ts'),
      ],
      'types.ts': [],
      'data.json': [],
      'value.ts': [],
    };
    expect(order(walk(table, ['main.ts']))).toEqual(['main.ts', 'value.ts']);
  });

  it('does not revisit files (handles cycles)', () => {
    const walked = walk(
      {
        'a.ts': [edge('./b', 'b.ts'), edge('dep-a', null)],
        'b.ts': [edge('./a', 'a.ts'), edge('dep-b', null)],
      },
      ['a.ts']
    );
    expect(order(walked)).toEqual(['a.ts', 'b.ts']);
    expect(packagesOf(walked).sort()).toEqual(['dep-a', 'dep-b']);
  });

  it('follows a file edge and does not treat it as a package', () => {
    const walked = walk(
      { 'entry.ts': [edge('./local', 'local.ts')], 'local.ts': [edge('external-dep', null)] },
      ['entry.ts']
    );
    expect(packagesOf(walked)).toEqual(['external-dep']);
  });

  it('skips a root that does not exist', () => {
    expect(order(walk({ 'main.ts': [] }, ['missing.ts', 'main.ts']))).toEqual(['main.ts']);
  });

  it('D39: counts a bare value edge without a file as a package, never a type or asset edge', () => {
    const walked = walk(
      {
        'main.ts': [
          edge('pkg-value', null),
          edge('pkg-type', null, 'type'),
          edge('pkg-asset/theme.css', null, 'asset'),
          edge('./unresolved', null),
        ],
      },
      ['main.ts']
    );
    expect(packagesOf(walked)).toEqual(['pkg-value']);
  });
});
