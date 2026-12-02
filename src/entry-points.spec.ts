import { expect, it, vi } from 'vitest';

// Only ./typescript loads TypeScript, and only when an adapter calls its factories. The federation
// config imports ./config while it evaluates; tsconfig `paths` are read later, by the navigator.
const loaded = vi.hoisted(() => ({ typescript: false }));
vi.mock('typescript', () => {
  loaded.typescript = true;
  throw new Error('an entry point loaded typescript');
});

it.each([
  ['.', './index.js', 'federationBuilder'],
  ['./config', './config.js', 'withNativeFederation'],
  ['./domain', './domain.js', 'CHUNK_PREFIX'],
  ['./internal', './internal.js', 'matchesExternal'],
  ['./internal/browser', './internal/browser.js', 'AbortedError'],
  ['./typescript', './typescript.js', 'typescriptNavigator'],
])('loads %s without TypeScript', async (_, file, name) => {
  await expect(import(file)).resolves.toHaveProperty(name);
  expect(loaded.typescript).toBe(false);
});

// Guards the mock itself: loading TypeScript trips it here, as it would in the rows above.
it('loads TypeScript once an adapter calls a ./typescript factory', async () => {
  const { typescriptNavigator } = await import('./typescript.js');
  await expect(
    typescriptNavigator({ workspaceRoot: '/', aliasSource: null, tsConfig: null })
  ).rejects.toThrow();
  expect(loaded.typescript).toBe(true);
});
