import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { packagesOf, walkImports, type WalkedImports } from './walk-imports.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import type { ImportEdge, ModuleAnalyzer, Resolve } from '../../domain/core/analyzer.contract.js';

const ROOT = path.resolve('/proj');
const f = (rel: string) => path.join(ROOT, rel);
const name = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');

type Edge = ImportEdge & { file: string | null };

describe('walkImports', () => {
  const edge = (specifier: string, file: string | null, kind: ImportEdge['kind'] = 'value') => ({
    specifier,
    file: file && f(file),
    kind,
  });

  // An analyzer answering from a table; every listed file exists.
  const resolving =
    (table: Record<string, Edge[]>): Resolve =>
    (specifier, fromFile) =>
      table[name(fromFile)]?.find(edge => edge.specifier === specifier)?.file ?? null;

  function walk(table: Record<string, Edge[]>, roots: string[]) {
    const io = createMemoryIo();
    for (const file of Object.keys(table)) io.setFile(f(file), '');
    const analyzer: Pick<ModuleAnalyzer, 'imports'> = {
      imports: file => table[name(file)] ?? [],
    };
    return walkImports(io, analyzer, roots.map(f), resolving(table));
  }

  const order = (walked: WalkedImports) => [...walked.keys()].map(name);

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
    const analyzer: Pick<ModuleAnalyzer, 'imports'> = {
      imports: file => {
        read.push(name(file));
        return table[name(file) as keyof typeof table] ?? [];
      },
    };
    const walked = new Map();

    walkImports(io, analyzer, [f('main.ts')], resolving(table), walked);
    const extended = walkImports(
      io,
      analyzer,
      [f('main.ts'), f('seed.ts')],
      resolving(table),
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
        edge('./data.json', null),
        edge('./value', 'value.ts'),
      ],
      'types.ts': [],
      'data.json': [],
      'value.ts': [],
    };
    expect(order(walk(table, ['main.ts']))).toEqual(['main.ts', 'value.ts']);
  });

  // The file it leads to decides, not how the import is written.
  it.each([
    ['./worker.ts?worker', 'worker.ts', 'value'],
    ['./chart.js', 'chart.ts', 'value'],
    ['highlight.js', null, 'value'],
  ])('reads %s, which leads to %s, as %s', (specifier, file, kind) => {
    const table = { 'main.ts': [edge(specifier, file)], ...(file && { [file]: [] }) };
    const walked = walk(table, ['main.ts']);
    expect(walked.get(f('main.ts'))?.[0]).toEqual({ specifier, file: file && f(file), kind });
  });

  it.each([
    ['./data.JSON', 'data.JSON'],
    ['./logo.svg?raw', 'logo.svg'],
    ['./model.glb', 'model.glb'],
  ])('reads %s, which the analyzer does not resolve, as the asset it names', (specifier, file) => {
    const walked = walk({ 'main.ts': [edge(specifier, null)], [file]: [] }, ['main.ts']);
    const expected = { specifier, file: f(file), kind: 'asset' };
    expect(walked.get(f('main.ts'))?.[0]).toEqual(expected);
    expect(order(walked)).toEqual(['main.ts']);
  });

  // An adapter wraps the analyzer to have such files read.
  it('follows any file the analyzer resolves to', () => {
    const table = {
      'main.ts': [edge('./app.vue', 'app.vue')],
      'app.vue': [edge('dep', null)],
    };
    expect(packagesOf(walk(table, ['main.ts']))).toEqual(['dep']);
  });

  it('keeps a type import of an asset a type', () => {
    const walked = walk({ 'main.ts': [edge('./data.json', null, 'type')] }, ['main.ts']);
    expect(walked.get(f('main.ts'))?.[0]?.kind).toBe('type');
  });

  it('follows an asset specifier that names a script after all', () => {
    const table = {
      'main.ts': [edge('./button.css', 'button.css.ts')],
      'button.css.ts': [edge('styles', null)],
    };
    expect(packagesOf(walk(table, ['main.ts']))).toEqual(['styles']);
  });

  it.each(['button.css.d.ts', 'button.d.css.ts', null])(
    'follows no asset import that resolves to %s',
    file => {
      const walked = walk(
        {
          'main.ts': [edge('./button.css', file)],
          'button.css': [],
          'button.css.d.ts': [],
          'button.d.css.ts': [],
        },
        ['main.ts']
      );
      expect(order(walked)).toEqual(['main.ts']);
    }
  );

  // A compiler answers the script, a bundler loads the file that is named in full.
  it('follows no script beside the asset itself', () => {
    const table = {
      'main.ts': [edge('./button.css', 'button.css.ts')],
      'button.css': [],
      'button.css.ts': [edge('styles', null)],
    };
    expect(order(walk(table, ['main.ts']))).toEqual(['main.ts']);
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
          edge('./theme.css', null),
          edge('./unresolved', null),
        ],
      },
      ['main.ts']
    );
    expect(packagesOf(walked)).toEqual(['pkg-value']);
  });
});
