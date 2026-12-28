import type * as nodePath from 'path';
import { expect, it, vi } from 'vitest';

vi.mock('path', async () => {
  const actual = await vi.importActual<typeof nodePath>('path');
  return { ...actual.win32, default: actual.win32 };
});

const { followingDeclarations } = await import('./declaration-script.js');
const { createPackageJsonRepository } = await import('../io/package-json-repository.js');
const { createMemoryIo } = await import('../io/__test-helpers__/memory-io.js');

it('names the script the package.json exports for a declaration file on a Windows path', () => {
  const io = createMemoryIo()
    .setFile(
      'C:\\ws\\dist\\lib\\package.json',
      JSON.stringify({ types: './index.d.ts', module: './fesm2022/org-lib.mjs' })
    )
    .setFile('C:\\ws\\dist\\lib\\index.d.ts', '')
    .setFile('C:\\ws\\dist\\lib\\fesm2022\\org-lib.mjs', '');
  const navigator = followingDeclarations(
    { io, repo: createPackageJsonRepository(io) },
    {
      aliases: () => ({}),
      resolve: () => 'C:\\ws\\dist\\lib\\index.d.ts',
      imports: () => [],
      session: () => ({ exports: () => null }),
    },
    'browser'
  );
  expect(navigator.resolve('./lib', 'C:\\ws\\dist\\a.ts', { aliases: {} })).toBe(
    'C:\\ws\\dist\\lib\\fesm2022\\org-lib.mjs'
  );
});
