import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const TYPESCRIPT_ONLY_IN_PROVIDER = {
  name: 'typescript',
  message: 'Only src/lib/typescript imports typescript; reach it through a provider.',
};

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
    // Only the ./typescript provider loads TypeScript; every other entry point must load without
    // it (docs/architecture/typescript-dependency.md).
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
    // Layer boundary: core/config must reach the filesystem / crypto / glob
    // through IoPort (the nodeIo adapter), never the Node built-ins directly.
    // Specs may still use them to assert against real implementations.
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
