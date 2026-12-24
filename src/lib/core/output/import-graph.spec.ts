import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { typescriptAnalysis, typescriptNavigator } from '../../../typescript.js';
import { withNativeFederation } from '../../config/with-native-federation.js';
import type {
  FederationConfig,
  NormalizedFederationConfig,
} from '../../domain/config/federation-config.contract.js';
import type { FederationInfo } from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { sharedPackageJsonRepository } from '../../utils/package/package-info.js';
import { createEsbuildAdapter } from '../__test-helpers__/esbuild-adapter.js';
import { federationBuilder } from '../federation-builder.js';
import { importGraphCore } from './import-graph.js';

const manifest = (name: string, exports: Record<string, string>) =>
  JSON.stringify({ name, version: '1.0.0', type: 'module', exports });

const FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'ws', version: '1.0.0', type: 'module' }),
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      module: 'esnext',
      moduleResolution: 'bundler',
      paths: { '@org/data': ['./libs/data.ts'], sdk: ['./libs/sdk.ts'] },
    },
  }),
  'node_modules/p1/package.json': manifest('p1', { '.': './index.js' }),
  'node_modules/p1/index.js': `export const p1 = 'p1';`,
  'node_modules/p2/package.json': manifest('p2', { '.': './index.js' }),
  'node_modules/p2/index.js': `import { p1 } from 'p1'; export const p2 = p1 + 'p2';`,
  // `date` has two names, is imported by path, and imports itself through a private file.
  'node_modules/lib/package.json': manifest('lib', {
    '.': './index.js',
    './date': './date.js',
    './date.js': './date.js',
  }),
  'node_modules/lib/index.js': `export { date } from './private.js'; export const lib = 'lib';`,
  'node_modules/lib/private.js': `export { date } from './date.js';`,
  'node_modules/lib/date.js': `import { p1 } from 'p1'; import './private.js'; export const date = () => p1;`,
  'libs/data.ts': `export const data = 'data';`,
  'libs/sdk.ts': `import { p1 } from 'p1'; export const sdk = p1;`,
  'app/one.ts': `
    import { lib } from 'lib';
    import { date } from 'lib/date';
    import { date as same } from 'lib/date.js';
    import { p2 } from 'p2';
    export const run = async () => [lib, date(), same(), p2, (await import('./lazy')).lazy];`,
  'app/lazy.ts': `import { p1 } from 'p1'; export const lazy = 'lazy' + p1;`,
  'app/plain.ts': `export const plain = 'plain';`,
  'app/main.ts': `import './boot';`,
  'app/boot.ts': `import { data } from '../libs/data'; import 'unshared'; console.log(data);`,
};

const CONFIG: FederationConfig = {
  name: 'ws',
  exposes: { './One': './app/one.ts' },
  shared: {
    packages: { p1: { build: 'pool', pool: 'p' }, p2: { build: 'pool', pool: 'p' }, lib: {} },
  },
  sharedMappings: { packages: { '@org/data': { entries: { '@org/data': 'libs/data.ts' } } } },
  features: { importGraph: true },
};

function createWorkspace(files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-import-graph-'));
  onTestFinished(() => nodeIo.removeDir(root));
  const write = (file: string, text: string) => {
    nodeIo.mkdirp(path.dirname(path.join(root, file)));
    nodeIo.writeText(path.join(root, file), text);
  };
  for (const [file, text] of Object.entries({ ...FILES, ...files })) write(file, text);

  return {
    root,
    write,
    async build(
      config: Partial<FederationConfig> = {},
      { entryPoints = ['app/main.ts'], cacheRoot = '.cache' } = {}
    ) {
      // A name of its own: Node caches a config module by its URL.
      const federationConfig = `federation.config.${builds++}.mjs`;
      const declared = withNativeFederation({ ...CONFIG, ...config });
      write(federationConfig, `export default ${JSON.stringify(declared)};`);
      const adapter = createEsbuildAdapter({ root, minify: false });
      const setup = vi.spyOn(adapter, 'setup');
      const fb = await federationBuilder.init({
        options: {
          workspaceRoot: root,
          outputPath: 'dist',
          federationConfig,
          tsConfig: 'tsconfig.json',
          entryPoints,
          navigator: typescriptNavigator,
          analysis: typescriptAnalysis,
          cacheRoot,
          dev: true,
        },
        adapter,
      });
      onTestFinished(() => fb.close());
      await fb.build();
      const read = (): FederationInfo =>
        JSON.parse(nodeIo.readText(path.join(root, 'dist/remoteEntry.json')));
      return { fb, read, info: read(), kinds: setup.mock.calls.map(([, { kind }]) => kind) };
    },
  };
}

let builds = 0;

const entryFile = ({ shared }: FederationInfo, name: string) =>
  shared.find(s => s.entries[name])!.entries[name]!;

describe('features.importGraph', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'notice').mockImplementation(() => {});
  });

  it('publishes per bundle what each script imports', async () => {
    const { info } = await createWorkspace().build();
    const { bundles } = info.graph!;
    const [p1, p2] = [entryFile(info, 'p1'), entryFile(info, 'p2')];
    const exposed = info.exposes[0]!.outFileName;

    expect(bundles).toHaveLength(4);
    expect(bundles.find(bundle => bundle[p2])).toEqual({ [p1]: {}, [p2]: { static: ['p1'] } });
    const one = bundles.find(bundle => bundle[exposed])!;
    const [lazy] = one[exposed]!.dynamic!;
    expect(one[lazy!.slice(2)]).toEqual({ static: ['p1'] });
  });

  it('leaves out assets, and a bundle without scripts', () => {
    const files = (...names: string[]) =>
      names.map(fileName => ({ fileName, platform: 'browser' as const }));
    const federationCache = {
      cachePath: '.cache',
      sharedFiles: { a: files('a.js', 'a.js.map'), css: files('b.css') },
    };
    const graph = importGraphCore(
      { io: nodeIo, repo: sharedPackageJsonRepository },
      {} as NormalizedFederationConfig,
      { federationCache } as unknown as BuildContext,
      { 'a.js': {} }
    );
    expect(graph.bundles).toEqual([{ 'a.js': {} }]);
  });

  it('publishes the imports no built file shows, as they are after a rebuild', async () => {
    const { root, write, build } = createWorkspace();
    const { fb, info, read } = await build();
    expect(info.graph!.sources).toEqual({
      lib: ['lib/date.js'],
      'app/main.ts': ['@org/data', 'unshared'],
    });

    write('app/boot.ts', `import 'p1';`);
    await fb.build({ modifiedFiles: [path.join(root, 'app/boot.ts')] });
    expect(read().graph!.sources['app/main.ts']).toEqual(['p1']);
  });

  // `@org/data` reads a private file that imports a sibling of `@org/ui`, which must not leak in.
  const LIBRARIES = {
    'libs/ui/index.ts': `
      export * from './button'; export * from '@org/ui/card'; export * from '../data';`,
    'libs/ui/button.ts': `export const button = 'button';`,
    'libs/ui/card.ts': `export { button as card } from './button';`,
    'libs/ui/icon.ts': `export const icon = 'icon';`,
    'libs/data.ts': `export { data } from './private'; export * from './ui/index';`,
    'libs/data-more.ts': `export { data as more } from './data';`,
    'libs/private.ts': `import '@org/ui/icon'; export const data = 'data';`,
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        paths: {
          '@org/data': ['./libs/data.ts'],
          '@org/data/more': ['./libs/data-more.ts'],
          '@org/ui': ['./libs/ui/index.ts'],
          '@org/ui/*': ['./libs/ui/*'],
        },
      },
    }),
    'app/one.ts': `
      import '@org/ui'; import '@org/ui/button'; import '@org/ui/card'; import '@org/ui/icon';
      import '@org/data'; import '@org/data/more';`,
  };

  it.each([{ build: 'package' }, { build: 'all' }] as const)(
    'names the siblings each mapping package entry imports, and no other package: $build',
    async ({ build: mode }) => {
      const { build } = createWorkspace(LIBRARIES);
      const { info } = await build({
        shared: undefined,
        sharedMappings: {
          packages: {
            '@org/ui': {
              build: mode,
              entries: {
                '@org/ui': 'libs/ui/index.ts',
                '@org/ui/button': 'libs/ui/button.ts',
                '@org/ui/card': 'libs/ui/card.ts',
                '@org/ui/icon': 'libs/ui/icon.ts',
              },
            },
            '@org/data': {
              build: mode,
              entries: { '@org/data': 'libs/data.ts', '@org/data/more': 'libs/data-more.ts' },
            },
          },
        },
      });
      expect(info.graph!.bundles).toHaveLength(mode === 'all' ? 2 : 3);
      expect(info.graph!.sources).toEqual({
        '@org/ui': ['@org/ui/button', '@org/ui/card'],
        '@org/ui/card': ['@org/ui/button'],
        '@org/data/more': ['@org/data'],
        'app/main.ts': ['@org/data', 'unshared'],
      });
    }
  );

  it('names an import that is left bare where tsconfig paths point it at a file', async () => {
    const { build } = createWorkspace({ 'app/boot.ts': `import 'sdk'; import '../libs/data';` });
    const { info } = await build({ externals: ['sdk'] });
    expect(info.graph!.sources['app/main.ts']).toEqual(['sdk', '@org/data']);
  });

  it('reads through a library that is not published', async () => {
    const { build } = createWorkspace({ 'app/boot.ts': `import 'sdk'; import '../libs/data';` });
    const { info } = await build();
    expect(info.graph!.sources['app/main.ts']).toEqual(['@org/data', 'p1']);
  });

  it('keeps the names apart from a mapping whose file is gone on a rebuild', async () => {
    const { root, write, build } = createWorkspace();
    const { fb } = await build();
    const navigator = await typescriptNavigator({
      workspaceRoot: root,
      aliasSource: null,
      tsConfig: null,
    });
    const federationCache = { cachePath: '.cache', navigator };
    write('app/boot.ts', `import 'unshared';`);
    nodeIo.remove(path.join(root, 'libs/data.ts'));
    const { sources } = importGraphCore(
      { io: nodeIo, repo: sharedPackageJsonRepository },
      { ...fb.config, shared: {} },
      { ...fb.options, federationCache } as BuildContext,
      {}
    );
    expect(sources).toEqual({ 'app/main.ts': ['unshared'] });
  });

  it('leaves an import of a missing file out', async () => {
    const { build } = createWorkspace({ 'app/boot.ts': `import './gone'; import '../libs/data';` });
    const { info } = await build();
    expect(info.graph!.sources['app/main.ts']).toEqual(['@org/data']);
  });

  it('finds the entry points a linked package imports by its own name', async () => {
    const { root, build } = createWorkspace({
      'linked/package.json': manifest('linked', { '.': './index.js', './sub': './sub.js' }),
      'linked/index.js': `export { sub } from 'linked/sub';`,
      'linked/sub.js': `export const sub = 'sub';`,
      'app/one.ts': `export { sub } from 'linked'; import 'linked/sub';`,
    });
    fs.symlinkSync(
      path.join(root, 'linked'),
      path.join(root, 'node_modules/linked'),
      // Needs no rights on Windows.
      'junction'
    );
    const { info } = await build({ shared: { packages: { linked: {} } } });
    expect(info.graph!.sources['linked']).toEqual(['linked/sub']);
  });

  it('finds the edges from and to a main without an extension', async () => {
    const { build } = createWorkspace({
      'node_modules/cjs/package.json': JSON.stringify({
        name: 'cjs',
        version: '1.0.0',
        main: './lib/index',
      }),
      'node_modules/cjs/lib/index.js': `exports.sub = require('../sub');`,
      'node_modules/cjs/sub.js': `module.exports = 'sub';`,
      'node_modules/cjs/two.js': `exports.main = require('./lib/index');`,
      'app/one.ts': `import 'cjs'; import 'cjs/sub'; import 'cjs/two';`,
    });
    const { info } = await build({ shared: { packages: { cjs: {} } } });
    expect(info.graph!.sources).toMatchObject({
      cjs: ['cjs/sub'],
      'cjs/two': ['cjs'],
    });
  });

  it('names an absolute entry point relative to the workspace', async () => {
    const { root, build } = createWorkspace();
    const { info } = await build({}, { entryPoints: [path.join(root, 'app/main.ts')] });
    expect(info.graph!.sources['app/main.ts']).toEqual(['@org/data', 'unshared']);
    expect(JSON.stringify(info.graph)).not.toContain(root);
  });

  it('leaves out an entry point that is an exposed module', async () => {
    const { info } = await createWorkspace().build(
      { sharedMappings: undefined },
      { entryPoints: ['app/one.ts'] }
    );
    expect(info.graph!.sources).toEqual({ lib: ['lib/date.js'] });
  });

  it('publishes no sources when nothing is shared', async () => {
    const { info } = await createWorkspace().build({
      exposes: { './Plain': './app/plain.ts' },
      shared: undefined,
      sharedMappings: undefined,
    });
    expect(info.graph).toEqual({ bundles: [{ [info.exposes[0]!.outFileName]: {} }], sources: {} });
  });

  it('publishes the graph of a cold build from a cache filled without it', async () => {
    const { build } = createWorkspace();
    await build({ features: {} });
    const cached = await build();
    expect(cached.kinds).not.toContain('shared');

    const cold = await build({}, { cacheRoot: '.empty-cache' });
    expect(cold.kinds).toContain('shared');
    expect(cached.info).toEqual(cold.info);
  });

  it('publishes no graph by default', async () => {
    const { info } = await createWorkspace().build({ features: {} });
    expect('graph' in info).toBe(false);
  });
});
