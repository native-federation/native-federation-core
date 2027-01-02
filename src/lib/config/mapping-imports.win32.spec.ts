import type * as nodePath from 'path';
import { expect, it, vi } from 'vitest';

// An analyzer answers with backslashes on Windows, so the entry points must be compared in that
// spelling.
vi.mock('path', async () => {
  const actual = await vi.importActual<typeof nodePath>('path');
  return { ...actual.win32, default: actual.win32 };
});

const { createMappingImportResolverCore } = await import('./mapping-imports.js');
const { standInAnalyzer } = await import('./__test-helpers__/stand-in-analyzer.js');
const { mappingPackages } = await import('./__test-helpers__/mapping-packages.js');
const { createMemoryIo } = await import('../utils/io/__test-helpers__/memory-io.js');

const UI = 'C:\\ws\\libs\\ui';

it.each([
  ['the entry point', 'index.ts', `export * from './button';`],
  // Its exports cannot be listed, or are none; the file itself is enough.
  ['an entry point with a star of a package', 'index.ts', `export * from 'pkg';`],
  ['an entry point without exports', 'index.ts', `import './button';`],
  ['a file it exports', 'button.ts', `export * from './button';`],
])('rewrites an import of %s', (_, imported, barrel) => {
  const io = createMemoryIo()
    .setFile(`${UI}\\index.ts`, barrel)
    .setFile(`${UI}\\button.ts`, 'export const button = 1;');
  const mappings = mappingPackages(
    { '@org/ui': `${UI}\\index.ts` },
    { '@org/ui': { requiredVersion: { version: '1.0.0' } } }
  );
  const resolve = createMappingImportResolverCore(mappings, io, standInAnalyzer(io));

  expect(resolve(`${UI}\\${imported}`, 'C:\\ws\\app\\main.ts')).toBe('@org/ui');
});
