import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { createEsbuildAdapter } from './__test-helpers__/esbuild-adapter.js';
import { federationBuilder } from './federation-builder.js';

// The app imports impl.ts by its path, as a compiler emits it; the library publishes that file
// through the alias of its own nested library.
const FILES = {
  'package.json': JSON.stringify({ name: 'workspace', version: '1.0.0' }),
  'libs/ui/index.ts': `export * from '@org/ui/card';`,
  'libs/ui/card/index.ts': `export * from '../impl';`,
  'libs/ui/impl.ts': `export const impl = 'text of impl';`,
  'app/one.ts': `
    import * as ui from '@org/ui';
    import { impl } from '../libs/ui/impl';
    export const one = [ui, impl];`,
};

const CONFIG = withNativeFederation({
  name: 'app',
  exposes: { './One': './app/one.ts' },
  sharedMappings: {
    packages: {
      '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts' } },
      '@org/ui/card': { entries: { '@org/ui/card': 'libs/ui/card/index.ts' } },
    },
  },
});

// Each moves a folder away, leaves a link and returns the workspace root.
const LAYOUTS: Record<string, (ws: string, elsewhere: string) => string> = {
  'without a link': ws => ws,
  'in a linked workspace': (ws, elsewhere) => {
    fs.symlinkSync(ws, elsewhere, 'junction');
    return elsewhere;
  },
  'with one linked library': (ws, elsewhere) => {
    fs.renameSync(path.join(ws, 'libs/ui'), elsewhere);
    fs.symlinkSync(elsewhere, path.join(ws, 'libs/ui'), 'junction');
    return ws;
  },
};

it.each(Object.keys(LAYOUTS))('bundles a mapped file once %s', async layout => {
  for (const level of ['info', 'notice'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const base = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-linked-'));
  onTestFinished(() => nodeIo.removeDir(base));
  const files = { ...FILES, 'federation.config.mjs': `export default ${JSON.stringify(CONFIG)};` };
  for (const [file, text] of Object.entries(files)) {
    nodeIo.mkdirp(path.dirname(path.join(base, 'ws', file)));
    nodeIo.writeText(path.join(base, 'ws', file), text);
  }
  const root = LAYOUTS[layout]!(path.join(base, 'ws'), path.join(base, 'elsewhere'));

  const fb = await federationBuilder.init({
    options: {
      workspaceRoot: root,
      outputPath: 'dist',
      federationConfig: 'federation.config.mjs',
      ...standInOptions(nodeIo),
    },
    adapter: createEsbuildAdapter({ root, minify: false }),
  });
  onTestFinished(() => fb.close());
  await fb.build();

  const holding = fb.outputFiles
    .map(({ fileName }) => fileName)
    .filter(file => file.endsWith('.js'))
    .filter(file => nodeIo.readText(path.join(root, 'dist', file)).includes('text of impl'));
  expect(holding).toHaveLength(1);
  expect(warn).not.toHaveBeenCalled();
});
