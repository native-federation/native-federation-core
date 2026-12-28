import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { resolveModuleFile } from './module-file.js';
import { createMemoryIo } from './io/__test-helpers__/memory-io.js';

const resolved = (files: string[], p: string) => {
  const io = createMemoryIo();
  for (const file of files) io.setFile(file, '');
  return resolveModuleFile(io, p);
};

describe('resolveModuleFile', () => {
  it.each([
    ['a file as it is', ['/ws/a.ts'], '/ws/a.ts', '/ws/a.ts'],
    ['a file without its extension', ['/ws/a.tsx'], '/ws/a', '/ws/a.tsx'],
    ["a folder's index", ['/ws/a/index.ts'], '/ws/a', '/ws/a/index.ts'],
    ['the file before the folder', ['/ws/a.ts', '/ws/a/index.ts'], '/ws/a', '/ws/a.ts'],
    ['the source in the workspace', ['/ws/a.js', '/ws/a.ts'], '/ws/a', '/ws/a.ts'],
    ['the .ts file of a missing .js', ['/ws/a.ts'], '/ws/a.js', '/ws/a.ts'],
    ['the .tsx file of a missing .js', ['/ws/a.tsx'], '/ws/a.js', '/ws/a.tsx'],
    ['the .mts file of a missing .mjs', ['/ws/a.mts'], '/ws/a.mjs', '/ws/a.mts'],
    ['a .js file before its source', ['/ws/a.js', '/ws/a.ts'], '/ws/a.js', '/ws/a.js'],
    // As bundlers do: the source an installed package ships beside its script is not what runs.
    [
      'the script in node_modules',
      ['/ws/node_modules/p/a.js', '/ws/node_modules/p/a.ts'],
      '/ws/node_modules/p/a',
      '/ws/node_modules/p/a.js',
    ],
    [
      "the script of a folder's index in node_modules",
      ['/ws/node_modules/p/lib/index.js', '/ws/node_modules/p/lib/index.ts'],
      '/ws/node_modules/p/lib',
      '/ws/node_modules/p/lib/index.js',
    ],
  ])('finds %s', (_, files, p, expected) => {
    expect(resolved(files, p)).toBe(path.resolve(expected));
  });

  it('finds nothing at a path without a file', () => {
    expect(resolved(['/ws/b.ts'], '/ws/a')).toBeNull();
  });
});
