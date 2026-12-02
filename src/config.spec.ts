import { expect, it, vi } from 'vitest';

// The federation config imports ./config while it evaluates; tsconfig `paths` are read later,
// during normalization, so ./config needs no TypeScript.
vi.mock('typescript', () => {
  throw new Error('./config loaded typescript');
});

it('loads ./config without TypeScript', async () => {
  await expect(import('./config.js')).resolves.toHaveProperty('withNativeFederation');
});
