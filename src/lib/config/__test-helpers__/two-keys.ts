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

export interface TwoKeyCase {
  files: readonly string[];
  keys: Readonly<Record<string, string>>;
  specifier: string;
  resolves: string;
}

const reversed = (keys: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(keys).reverse());

const EQUAL_PREFIXES = {
  files: ['libs/a/thing/core.ts', 'libs/b/thing/core.ts'],
  specifier: '@x/thing/core',
};

// Every shape in both key orders. Between two equal prefixes TypeScript's findBestPatternMatch
// keeps the key listed first, so that shape resolves a different file per order.
export const TWO_KEY_ORDERS: [string, TwoKeyCase][] = [
  ...Object.entries(TWO_KEYS).flatMap(([title, shape]): [string, TwoKeyCase][] => [
    [`${title}, keys as listed`, shape],
    [`${title}, keys reversed`, { ...shape, keys: reversed(shape.keys) }],
  ]),
  [
    "equal prefixes, '@x/*' listed first",
    {
      ...EQUAL_PREFIXES,
      keys: { '@x/*': 'libs/a/*', '@x/*/core': 'libs/b/*/core.ts' },
      resolves: 'libs/a/thing/core.ts',
    },
  ],
  [
    "equal prefixes, '@x/*/core' listed first",
    {
      ...EQUAL_PREFIXES,
      keys: { '@x/*/core': 'libs/b/*/core.ts', '@x/*': 'libs/a/*' },
      resolves: 'libs/b/thing/core.ts',
    },
  ],
];
