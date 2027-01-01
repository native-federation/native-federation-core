import { rmSync } from 'node:fs';
import { build } from 'esbuild';
import { glob } from 'tinyglobby';

// One file per source file, so the `./*.js` import specifiers stay right; `tsc` emits the `.d.ts`.
const entryPoints = await glob('src/**/*.ts', {
  ignore: ['src/**/*.spec.ts', 'src/**/*.test.ts', 'src/**/__test-helpers__/**'],
});

// Or the files of a deleted source stay.
rmSync('dist', { recursive: true, force: true });

await build({
  entryPoints,
  outdir: 'dist',
  outbase: 'src',
  bundle: false,
  format: 'esm',
  platform: 'node',
  target: 'esnext',
  logLevel: 'info',
});
