import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { createRealBundlerAdapter } from './__test-helpers__/real-bundler-adapter.js';
import { federationBuilder } from './federation-builder.js';

interface Workspace {
  files: Record<string, string>;
  mappings: Record<string, string>;
  linked: string;
  // What the app imports by its path, as a compiler emits it; its `impl.ts` when left out.
  imported?: string;
}

const WORKSPACES: Record<string, Workspace> = {
  "a barrel through a sibling's alias": {
    files: {
      'libs/ui/index.ts': `export * from '@org/ui/card';`,
      'libs/ui/card/index.ts': `export * from '../impl';`,
      'libs/ui/impl.ts': `export const impl = 'text of impl';`,
    },
    mappings: { '@org/ui': 'libs/ui/index.ts', '@org/ui/card': 'libs/ui/card/index.ts' },
    linked: 'libs/ui',
  },
  'a library reached by its alias and by a relative path': {
    files: {
      'libs/shared/index.ts': `export const X = 'shared';`,
      'libs/ui/index.ts': `export { X } from '@org/shared';\nexport * from './impl';`,
      'libs/ui/impl.ts': `export { X } from '../shared';\nexport const impl = 'text of impl';`,
    },
    mappings: { '@org/ui': 'libs/ui/index.ts', '@org/shared': 'libs/shared/index.ts' },
    linked: 'libs/shared',
  },
  'a library another one also loads with `import()`': {
    files: {
      'libs/shared/index.ts': `export * from './impl';`,
      'libs/shared/impl.ts': `export const impl = 'text of impl';`,
      'libs/ui/index.ts': `export * from '@org/shared';\nexport const load = () => import('../shared/impl');`,
    },
    mappings: { '@org/ui': 'libs/ui/index.ts', '@org/shared': 'libs/shared/index.ts' },
    linked: 'libs/shared',
    imported: '../libs/shared/impl',
  },
  'a barrel that imports a default and exports it as its own': {
    files: {
      'libs/ui/index.ts': `import D from './impl';\nexport default D;\nexport { impl } from './impl';`,
      'libs/ui/impl.ts': `export const impl = 'text of impl';\nexport default impl;`,
    },
    mappings: { '@org/ui': 'libs/ui/index.ts' },
    linked: 'libs/ui',
  },
  'a built library whose package.json names its ES module': {
    files: {
      'libs/ui/package.json': JSON.stringify({ main: 'cjs/ui.js', module: 'ui.js' }),
      'libs/ui/cjs/ui.js': `exports.impl = require('../impl.js').impl;`,
      'libs/ui/ui.js': `export * from './impl.js';`,
      'libs/ui/impl.js': `export const impl = 'text of impl';`,
    },
    mappings: { '@org/ui': 'libs/ui' },
    linked: 'libs/ui',
  },
  'a built library imported by its folder': {
    files: {
      'libs/ui/package.json': JSON.stringify({ module: 'esm/ui.js' }),
      'libs/ui/esm/ui.js': `export const impl = 'text of impl';`,
    },
    mappings: { '@org/ui': 'libs/ui/esm/ui.js' },
    linked: 'libs/ui',
    imported: '../libs/ui',
  },
  'a built file that also has a name by its path': {
    files: {
      'libs/ui/package.json': JSON.stringify({ module: 'impl.js' }),
      'libs/ui/impl.js': `export const impl = 'text of impl';`,
    },
    mappings: { '@org/*': 'libs/*' },
    linked: 'libs/ui',
  },
};

const app = (imported = '../libs/ui/impl') => `
  import * as ui from '@org/ui';
  import { impl } from '${imported}';
  export const one = [ui, impl];`;

const configOf = (mappings: Record<string, string>) =>
  withNativeFederation({
    name: 'app',
    exposes: { './One': './app/one.ts' },
    sharedMappings: {
      packages: Object.fromEntries(
        Object.entries(mappings).map(([name, file]) => [name, { entries: { [name]: file } }])
      ),
    },
  });

// Each moves a folder away, leaves a link and returns the workspace root.
const LAYOUTS: Record<string, (ws: string, elsewhere: string, library: string) => string> = {
  'without a link': ws => ws,
  'in a linked workspace': (ws, elsewhere) => {
    fs.symlinkSync(ws, elsewhere, 'junction');
    return elsewhere;
  },
  'with one linked library': (ws, elsewhere, library) => {
    fs.renameSync(path.join(ws, library), elsewhere);
    fs.symlinkSync(elsewhere, path.join(ws, library), 'junction');
    return ws;
  },
};

const CASES = Object.keys(WORKSPACES).flatMap(name =>
  Object.keys(LAYOUTS).map(layout => [name, layout] as const)
);

it.each(CASES)('bundles a mapped file once: %s, %s', async (name, layout) => {
  const { files, mappings, linked, imported } = WORKSPACES[name]!;
  for (const level of ['info', 'notice'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const base = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-linked-'));
  onTestFinished(() => nodeIo.removeDir(base));
  const all = {
    'package.json': JSON.stringify({ name: 'workspace', version: '1.0.0' }),
    'federation.config.mjs': `export default ${JSON.stringify(configOf(mappings))};`,
    'app/one.ts': app(imported),
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    nodeIo.mkdirp(path.dirname(path.join(base, 'ws', file)));
    nodeIo.writeText(path.join(base, 'ws', file), text);
  }
  const root = LAYOUTS[layout]!(path.join(base, 'ws'), path.join(base, 'elsewhere'), linked);

  const fb = await federationBuilder.init({
    options: {
      workspaceRoot: root,
      outputPath: 'dist',
      federationConfig: 'federation.config.mjs',
      ...standInOptions(nodeIo),
    },
    adapter: createRealBundlerAdapter({ root, minify: false }),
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
