import { defineConfig } from 'vite';

export default defineConfig(() => ({
  root: __dirname,
  cacheDir: 'node_modules/.vite',
  test: {
    name: 'core',
    watch: false,
    globals: true,
    // Imports CommonJS packages the way Node does, so a named import Node cannot find fails here too.
    deps: { interopDefault: false },
    environment: 'node',
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: 'coverage',
      provider: 'v8' as const,
    },
  },
}));
