// The tsconfig `paths` shapes where two keys produce one specifier, with the file TypeScript's
// `ts.resolveModuleName` resolves for it in either key order (checked with TypeScript 6.0).
export const TWO_KEYS = {
  'exact key vs wildcard': {
    files: ['libs/other/button.ts', 'libs/ui/src/button.ts'],
    keys: { '@org/ui/button': 'libs/other/button.ts', '@org/ui/*': 'libs/ui/src/*' },
    specifier: '@org/ui/button',
    resolves: 'libs/other/button.ts',
  },
  'longer wildcard prefix vs shorter': {
    files: ['libs/ui/src/button.ts', 'libs/ui/button/index.ts'],
    keys: { '@org/ui/*': 'libs/ui/src/*', '@org/*': 'libs/*' },
    specifier: '@org/ui/button',
    resolves: 'libs/ui/src/button.ts',
  },
} as const;

export const reversed = (keys: Record<string, string>) =>
  Object.fromEntries(Object.entries(keys).reverse());
