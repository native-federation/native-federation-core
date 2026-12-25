import { beforeEach, expect, it, vi } from 'vitest';

// TypeScript loads only when an adapter calls a ./typescript factory, or when normalize awaits
// fromTsConfig(...).get(). The federation config imports ./config while it evaluates.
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

it('calls fromTsConfig() without TypeScript', async () => {
  const { fromTsConfig } = await import('./config.js');
  fromTsConfig('tsconfig.json', { singleton: true }).only(['@org/ui']).package('@org/ui');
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

it('loads TypeScript once normalize awaits fromTsConfig(...).get()', async () => {
  const { fromTsConfig } = await import('./config.js');
  await expect(fromTsConfig('tsconfig.json').get({ workspaceRoot: '/' })).rejects.toThrow();
  expect(loaded.typescript).toBe(true);
});
