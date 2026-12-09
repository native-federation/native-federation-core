import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { packagesOf, walkImports, type WalkedImports } from './walk-imports.js';
import { createTypescriptNavigator } from '../../typescript/navigator.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { ImportEdge, ModuleNavigator } from '../../domain/core/providers.contract.js';

const ROOT = path.resolve('/proj');
const f = (rel: string) => path.join(ROOT, rel);

// The package scan: a walk from the package entry with no aliases, keeping the bare specifiers.
function reachedImportsCore(io: FileReaderPort, entry: string): string[] {
  const navigator = createTypescriptNavigator(io, {
    workspaceRoot: ROOT,
    aliasSource: null,
    tsConfig: null,
  });
  return packagesOf(walkImports(io, navigator, [entry], { aliases: {} }));
}

describe('the package scan', () => {
  it('collects bare external specifiers from import and export declarations', () => {
    const io = createMemoryIo().setFile(
      f('entry.ts'),
      `import { a } from 'react';
       export { b } from '@angular/core';`
    );
    expect(reachedImportsCore(io, f('entry.ts')).sort()).toEqual(['@angular/core', 'react']);
  });

  it('detects CommonJS require() specifiers', () => {
    const io = createMemoryIo().setFile(f('entry.ts'), `const x = require('lodash');`);
    expect(reachedImportsCore(io, f('entry.ts'))).toEqual(['lodash']);
  });

  // provideAnimationsAsync() reaches @angular/animations/browser only this way (core#168).
  it('detects dynamic import() specifiers', () => {
    const io = createMemoryIo().setFile(
      f('entry.ts'),
      `const load = () => import('@angular/animations/browser');
       const tpl = () => import(\`lazy-dep\`);`
    );
    expect(reachedImportsCore(io, f('entry.ts')).sort()).toEqual([
      '@angular/animations/browser',
      'lazy-dep',
    ]);
  });

  it('follows relative dynamic imports', () => {
    const io = createMemoryIo()
      .setFile(f('entry.ts'), `const m = () => import('./lazy');`)
      .setFile(f('lazy.ts'), `import 'lazy-external';`);
    expect(reachedImportsCore(io, f('entry.ts'))).toEqual(['lazy-external']);
  });

  // The target is only known at runtime, so there is nothing to keep.
  it('ignores dynamic imports with a computed specifier', () => {
    const io = createMemoryIo().setFile(
      f('entry.ts'),
      'const load = (name) => import(name); const t = (n) => import(`pkg/${n}`);'
    );
    expect(reachedImportsCore(io, f('entry.ts'))).toEqual([]);
  });

  it('follows relative imports and does not treat them as external', () => {
    const io = createMemoryIo()
      .setFile(f('entry.ts'), `import './local';`)
      .setFile(f('local.ts'), `import 'external-dep';`);
    expect(reachedImportsCore(io, f('entry.ts'))).toEqual(['external-dep']);
  });

  it('resolves a relative import to a directory index file', () => {
    const io = createMemoryIo()
      .setFile(f('entry.ts'), `import './feature';`)
      .setFile(f('feature/index.ts'), `import 'feat-dep';`);
    expect(reachedImportsCore(io, f('entry.ts'))).toEqual(['feat-dep']);
  });

  it('does not revisit files (handles cycles)', () => {
    const io = createMemoryIo()
      .setFile(f('a.ts'), `import './b'; import 'dep-a';`)
      .setFile(f('b.ts'), `import './a'; import 'dep-b';`);
    expect(reachedImportsCore(io, f('a.ts')).sort()).toEqual(['dep-a', 'dep-b']);
  });

  it('returns nothing when the entry file does not exist', () => {
    expect(reachedImportsCore(createMemoryIo(), f('missing.ts'))).toEqual([]);
  });
});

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
