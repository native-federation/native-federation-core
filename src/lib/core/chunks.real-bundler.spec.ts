import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { typescriptAnalysis, typescriptNavigator } from '../../typescript.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { createEsbuildAdapter } from './__test-helpers__/esbuild-adapter.js';
import { expectChunks } from './__test-helpers__/expect-chunks.js';
import { federationBuilder } from './federation-builder.js';
import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';
import type { NFBuildAdapter } from '../domain/core/build-adapter.contract.js';
import type { FederationInfo, ImportGraph } from '../domain/core/federation-info.contract.js';

// Builds with esbuild through core and checks `chunks` against the imports of the built files.

// Two entries that share state.js, so the package has a chunk, and a lazy one.
const library = (name: string, imports = '') => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({
    name,
    version: '1.0.0',
    type: 'module',
    exports: { '.': './index.js', './sub': './sub.js' },
  }),
  [`node_modules/${name}/state.js`]: `${imports}
    export const state = { of: '${name}' };`,
  [`node_modules/${name}/index.js`]: `
    export { state } from './state.js';
    export const lazy = () => import('./lazy.js');`,
  [`node_modules/${name}/sub.js`]: `export { state as sub } from './state.js';`,
  [`node_modules/${name}/lazy.js`]: `export const lazy = 'lazy ${name}';`,
});

// Not shared, so each bundle that imports it builds the same chunk.
const copied = {
  'node_modules/copied/package.json': JSON.stringify({
    name: 'copied',
    version: '1.0.0',
    type: 'module',
    exports: './index.js',
  }),
  'node_modules/copied/index.js': `export const copied = { of: 'copied' };`,
};
const usesCopied = (name: string) => ({
  ...library(name),
  [`node_modules/${name}/state.js`]: `export { copied as state } from 'copied';`,
});

// Core publishes the entries a remote imports.
const uses = (name: string) => `import '${name}'; import '${name}/sub';`;

const ui = { build: 'pool', pool: 'ui' } as const;

// Its main entry is the same file as that of another package whose name folds alike.
const twin = (name: string) => ({
  ...library(name),
  [`node_modules/${name}/index.js`]: `export const same = 1;`,
  [`node_modules/${name}/sub.js`]: `
    export const sub = '${name}';
    export const lazy = () => import('./lazy.js');`,
});

interface Fixture {
  files: Record<string, string>;
  exposes: Record<string, string>;
  packages: Record<string, DependencyConfig>;
  // How many files each list of a row has.
  rows: { packages: string[]; eager?: number; other?: number }[];
  // The exposed modules with chunks to preload.
  exposed?: string[];
}

const FIXTURES: Record<string, Fixture> = {
  'a pool with one preload, and two packages with one chunk': {
    files: {
      ...copied,
      ...library('p', `import 'q';`),
      ...library('q'),
      ...usesCopied('a'),
      ...usesCopied('b'),
      'one.ts': ['p', 'q', 'a', 'b'].map(uses).join('\n'),
    },
    exposes: { './One': './one.ts' },
    packages: { p: { ...ui, preload: true }, q: ui, a: { preload: true }, b: {} },
    // In no `other`: a chunk of a and b both.
    rows: [
      { packages: ['p', 'q'], eager: 1, other: 3 },
      { packages: ['a'], eager: 1, other: 1 },
      { packages: ['b'], other: 1 },
    ],
  },
  'a chunk of a package and of lazy views, and a worker': {
    files: {
      ...copied,
      ...usesCopied('a'),
      ...library('works'),
      ...library('plain'),
      'node_modules/plain/index.js': `export const plain = 1;`,
      'node_modules/plain/sub.js': `export const sub = 2;`,
      'state.ts': `export const state = { of: 'app' };`,
      'view1.ts': `import { copied } from 'copied'; export const view = [copied, 1];`,
      'view2.ts': `import { copied } from 'copied'; export const view = [copied, 2];`,
      'one.ts': `
        import { state } from './state';
        ${['a', 'works', 'plain'].map(uses).join('\n')}
        export const one = [state, () => import('./view1')];`,
      'two.ts': `
        import { state } from './state';
        export const two = [state, () => import('./view2')];`,
      'three.ts': `export const three = 3;`,
    },
    exposes: { './One': './one.ts', './Two': './two.ts', './Three': './three.ts' },
    packages: { a: {}, works: {}, plain: {} },
    rows: [
      { packages: ['a'], other: 1 },
      { packages: ['works'], other: 3 },
    ],
    exposed: ['./One', './Two'],
  },
  'one entry file of a package alone and of one in a pool': {
    files: {
      ...twin('to-kens'),
      ...twin('to_kens'),
      ...library('z'),
      'one.ts': ['to-kens', 'to_kens', 'z'].map(uses).join('\n'),
    },
    exposes: { './One': './one.ts' },
    packages: { 'to-kens': {}, to_kens: ui, z: ui },
    rows: [
      { packages: ['to-kens'], other: 1 },
      { packages: ['to_kens', 'z'], other: 3 },
    ],
  },
  'one entry file of two pools': {
    files: {
      ...twin('to-kens'),
      ...twin('to_kens'),
      ...library('y'),
      ...library('z'),
      'one.ts': ['to-kens', 'to_kens', 'y', 'z'].map(uses).join('\n'),
    },
    exposes: { './One': './one.ts' },
    packages: {
      'to-kens': { build: 'pool', pool: 'a' },
      y: { build: 'pool', pool: 'a' },
      to_kens: ui,
      z: ui,
    },
    rows: [
      { packages: ['to-kens', 'y'], other: 3 },
      { packages: ['to_kens', 'z'], other: 3 },
    ],
  },
};

const withWorker = (adapter: NFBuildAdapter): NFBuildAdapter => {
  const outdirs = new Map<string, string>();
  return {
    ...adapter,
    async setup(name, options) {
      outdirs.set(name, options.outdir);
      return adapter.setup(name, options);
    },
    async build(name, options) {
      const result = await adapter.build(name, options);
      if (!name.startsWith('works-')) return result;
      const fileName = path.join(outdirs.get(name)!, 'worker.js');
      nodeIo.writeText(fileName, 'self.onmessage = () => {};');
      return { ...result, outputs: [...result.outputs, { fileName, kind: 'asset' as const }] };
    },
  };
};

interface Output {
  info: FederationInfo;
  graph: ImportGraph['files'];
}

async function build(
  { files, exposes, packages }: Fixture,
  { relative = true, integrityHashes = true, platform = 'browser' as 'browser' | 'node' } = {}
): Promise<Output[]> {
  const root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-chunks-'));
  onTestFinished(() => nodeIo.removeDir(root));
  for (const level of ['info', 'notice', 'measure', 'warn', 'error', 'debug', 'verbose'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => {});
  }
  const config = withNativeFederation({
    name: 'app',
    exposes,
    shared: { packages },
    platform,
    chunkFiles: { relative },
    features: { integrityHashes },
  });
  const workspace = {
    'package.json': JSON.stringify({ name: 'workspace', version: '1.0.0', type: 'module' }),
    'federation.config.mjs': `export default ${JSON.stringify(config)};`,
    ...files,
  };
  for (const [file, text] of Object.entries(workspace)) {
    nodeIo.mkdirp(path.dirname(path.join(root, file)));
    nodeIo.writeText(path.join(root, file), text);
  }
  // The second build takes the shared bundles from the cache.
  const outputs: Output[] = [];
  for (const outputPath of ['cold', 'warm']) {
    const adapter = createEsbuildAdapter({ root, minify: true });
    const setup = vi.spyOn(adapter, 'setup');
    const fb = await federationBuilder.init({
      options: {
        workspaceRoot: root,
        outputPath,
        federationConfig: 'federation.config.mjs',
        navigator: typescriptNavigator,
        analysis: typescriptAnalysis,
        cacheRoot: '.cache',
        dev: false,
      },
      adapter: withWorker(adapter),
    });
    onTestFinished(() => fb.close());
    await fb.build();
    expect(setup.mock.calls.some(([, { kind }]) => kind === 'shared')).toBe(outputPath === 'cold');
    const readJson = (file: string) =>
      JSON.parse(nodeIo.readText(path.join(root, outputPath, file)));
    outputs.push({ info: readJson('remoteEntry.json'), graph: readJson('nf-graph.json').files });
  }
  return outputs;
}

// The rows with the length of each list, and the exposed modules that have one.
const counted = ({ chunks = {} }: FederationInfo) => {
  const { exposed, ...rows } = chunks;
  return {
    rows: Object.values(rows).map(({ packages, eager, other }) => ({
      packages,
      ...(eager && { eager: eager.length }),
      ...(other && { other: other.length }),
    })),
    exposed: exposed && Object.keys(exposed.exposes!),
  };
};

describe.each(Object.entries(FIXTURES))('chunks: %s', (_, fixture) => {
  const { rows, exposed } = fixture;

  it.each([
    ['by default', {}],
    ['with bare chunk imports', { relative: false }],
    ['for node', { platform: 'node' as const }],
  ])('says which hashes go together %s', async (_, options) => {
    const [cold, warm] = await build(fixture, options);

    expect(counted(cold!.info)).toEqual({ rows, exposed });
    expect(cold!.info.chunks!['exposed'] ?? {}).not.toHaveProperty('other');
    expectChunks(cold!.info, cold!.graph);
    expect(warm).toEqual(cold);
  });

  it('publishes only what to preload without integrityHashes', async () => {
    const [cold, warm] = await build(fixture, { integrityHashes: false });

    const eagerRows = rows.flatMap(({ packages, eager }) => (eager ? [{ packages, eager }] : []));
    expect(counted(cold!.info)).toEqual({ rows: eagerRows, exposed });
    expect(warm).toEqual(cold);
  });
});
