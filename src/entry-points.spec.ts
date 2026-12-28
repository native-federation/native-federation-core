import * as path from 'path';
import { beforeEach, expect, it, vi } from 'vitest';

// TypeScript loads only when a ./typescript factory is called. The federation config imports ./config
// while it evaluates.
const loaded = vi.hoisted(() => ({ typescript: false }));
vi.mock('typescript', () => {
  loaded.typescript = true;
  throw new Error('an entry point loaded typescript');
});

beforeEach(() => {
  loaded.typescript = false;
});

it.each([
  ['.', './index.js', 'federationBuilder'],
  ['./config', './config.js', 'withNativeFederation'],
  ['./domain', './domain.js', 'BuildNotificationType'],
  ['./internal', './internal.js', 'matchesName'],
  ['./typescript', './typescript.js', 'typescriptNavigator'],
])('loads %s without TypeScript', async (_, file, name) => {
  await expect(import(file)).resolves.toHaveProperty(name);
  expect(loaded.typescript).toBe(false);
});

it('reads fromTsConfig() without TypeScript', async () => {
  const { fromTsConfig } = await import('./config.js');
  const builder = fromTsConfig('tsconfig.json', { singleton: true }).package('@org/ui');
  const readAliases = async () => ({ '@org/ui': [path.resolve('libs/ui/index.ts')] });
  await expect(builder.get({ workspaceRoot: process.cwd(), readAliases })).resolves.toEqual({
    packages: { '@org/ui': { singleton: true, entries: { '@org/ui': 'libs/ui/index.ts' } } },
  });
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
