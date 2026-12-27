import type * as nodePath from 'path';
import { describe, expect, it, vi } from 'vitest';

// TypeScript reports resolved files with forward slashes; running the navigator against path.win32
// checks that a relative import into a declaration file still compares as a Windows path.
vi.mock('path', async () => {
  const actual = await vi.importActual<typeof nodePath>('path');
  return { ...actual.win32, default: actual.win32 };
});

const { createTypescriptNavigator } = await import('./navigator.js');
const { createMemoryIo } = await import('../utils/io/__test-helpers__/memory-io.js');

describe('createTypescriptNavigator on Windows paths', () => {
  it('names the script the package.json exports for a relatively imported declaration file', () => {
    const io = createMemoryIo()
      .setFile(
        'C:\\ws\\dist\\lib\\package.json',
        JSON.stringify({ types: './index.d.ts', module: './fesm2022/org-lib.mjs' })
      )
      .setFile('C:\\ws\\dist\\lib\\index.d.ts', '')
      .setFile('C:\\ws\\dist\\lib\\fesm2022\\org-lib.mjs', '')
      .setFile('C:\\ws\\dist\\a.ts', '');
    const navigator = createTypescriptNavigator(io, {
      workspaceRoot: 'C:\\ws',
      aliasSource: null,
      tsConfig: null,
    });
    expect(navigator.resolve('./lib', 'C:\\ws\\dist\\a.ts', { aliases: {} })).toBe(
      'C:\\ws\\dist\\lib\\fesm2022\\org-lib.mjs'
    );
  });

  it('names a tsconfig that does not parse', () => {
    const aliasSource = 'C:\\ws\\tsconfig.json';
    const io = createMemoryIo().setFile(aliasSource, '{ "compilerOptions": ');

    expect(() =>
      createTypescriptNavigator(io, {
        workspaceRoot: 'C:\\ws',
        aliasSource,
        tsConfig: null,
      }).aliases()
    ).toThrow(`Could not parse ${aliasSource}`);
  });
});
