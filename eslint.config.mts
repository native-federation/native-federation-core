import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const TYPESCRIPT_ONLY_IN_PROVIDER = {
  name: 'typescript',
  message: 'Only src/lib/typescript imports typescript; reach it through a provider.',
};

const PROVIDER_IMPORTS_TYPES_ONLY =
  'The TypeScript provider imports only types, from domain/core/providers.contract.js.';

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'all',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
        },
      ],

      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always'],
      'no-unused-expressions': 'error',
      'no-duplicate-imports': 'error',
      'prefer-const': 'error',
      '@typescript-eslint/no-require-imports': 'warn',
    },
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    // Every other entry point must load without TypeScript: docs/architecture/typescript-dependency.md.
    files: ['src/**/*.ts'],
    ignores: ['src/lib/typescript/**', 'src/**/*.spec.ts', 'src/**/__test-helpers__/**'],
    rules: {
      'no-restricted-imports': ['error', { paths: [TYPESCRIPT_ONLY_IN_PROVIDER] }],
      'no-restricted-syntax': [
        'error',
        {
          selector: "ImportExpression[source.value='typescript']",
          message: TYPESCRIPT_ONLY_IN_PROVIDER.message,
        },
      ],
    },
  },
  {
    // Any navigator can take its place, so it knows core only by the contract.
    files: ['src/typescript.ts', 'src/lib/typescript/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/**/__test-helpers__/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^(\\.\\.|\\./lib)/(?!typescript/|domain/core/providers\\.contract\\.js$)|^\\./(index|config|domain|internal)\\.js$',
              message: PROVIDER_IMPORTS_TYPES_ONLY,
            },
            {
              regex: 'providers\\.contract\\.js$',
              allowTypeImports: true,
              message: PROVIDER_IMPORTS_TYPES_ONLY,
            },
          ],
        },
      ],
      // Replaces the options of the block above for src/typescript.ts, and still refuses `import('typescript')`.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression:not([source.value=/^\\..lib.typescript./])',
          message: PROVIDER_IMPORTS_TYPES_ONLY,
        },
      ],
    },
  },
  {
    files: ['src/lib/core/**/*.ts', 'src/lib/config/**/*.ts'],
    ignores: ['src/lib/core/**/*.spec.ts', 'src/lib/config/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            'fs',
            'node:fs',
            'fs/promises',
            'node:fs/promises',
            'crypto',
            'node:crypto',
            'tinyglobby',
          ]
            .map(name => ({
              name,
              message:
                'Do not import this in src/lib/core or src/lib/config. Use IoPort (nodeIo) from utils/io instead.',
            }))
            .concat(TYPESCRIPT_ONLY_IN_PROVIDER),
        },
      ],
    },
  },
];
