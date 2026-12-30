import type * as nodePath from 'path';
import { expect, it, vi } from 'vitest';

vi.mock('path', async () => {
  const actual = await vi.importActual<typeof nodePath>('path');
  return { ...actual.win32, default: actual.win32 };
});

const { followingDeclarations } = await import('./declaration-script.js');
const { createPackageJsonRepository } = await import('../io/package-json-repository.js');
const { createMemoryIo } = await import('../io/__test-helpers__/memory-io.js');

it.each(['C:\\ws\\dist\\lib\\index.d.ts', 'C:/ws/dist/lib/index.d.ts'])(
  'names the script the package.json exports for the declaration file %s',
  declaration => {
    const io = createMemoryIo()
      .setFile(
        'C:\\ws\\dist\\lib\\package.json',
        JSON.stringify({ types: './index.d.ts', module: './fesm2022/org-lib.mjs' })
      )
      .setFile('C:\\ws\\dist\\lib\\index.d.ts', '')
      .setFile('C:\\ws\\dist\\lib\\fesm2022\\org-lib.mjs', '');
    const analyzer = followingDeclarations(
      { io, repo: createPackageJsonRepository(io) },
      {
        aliases: () => ({}),
        resolver: () => () => declaration,
        imports: () => [],
        exports: () => null,
        onlyForwards: () => false,
      }
    );
    expect(analyzer.resolver({})('./lib', 'C:\\ws\\dist\\a.ts')).toBe(
      'C:\\ws\\dist\\lib\\fesm2022\\org-lib.mjs'
    );
  }
);

it.each(['c:/ws/libs/UI/a.ts', 'C:\\ws\\Libs\\ui\\a.ts'])(
  'gives the answer %s as on disk',
  file => {
    const onDisk = 'C:\\ws\\libs\\ui\\a.ts';
    const io = createMemoryIo({ caseInsensitive: true })
      .setFile(onDisk, '')
      .setDiskCase(file, onDisk);
    const analyzer = followingDeclarations(
      { io, repo: createPackageJsonRepository(io) },
      {
        aliases: () => ({}),
        resolver: () => () => file,
        imports: () => [],
        exports: () => null,
        onlyForwards: () => false,
      }
    );
    expect(analyzer.resolver({})('./a', 'C:\\ws\\b.ts')).toBe(onDisk);
  }
);

it('gives the file of a `#name` as on a Windows disk', () => {
  const io = createMemoryIo({ caseInsensitive: true })
    .setFile('C:\\ws\\lib\\package.json', '{"imports":{"#x":{"browser":"./Esm/X.js"}}}')
    .setFile('C:\\ws\\lib\\esm\\x.js', '')
    .setDiskCase('C:\\ws\\lib\\esm\\x.js', 'C:\\ws\\lib\\esm\\x.js');
  const analyzer = followingDeclarations(
    { io, repo: createPackageJsonRepository(io) },
    {
      aliases: () => ({}),
      resolver: () => () => null,
      imports: () => [],
      exports: () => null,
      onlyForwards: () => false,
    }
  );
  expect(analyzer.resolver({})('#x', 'C:\\ws\\lib\\a.js')).toBe('C:\\ws\\lib\\esm\\x.js');
});
