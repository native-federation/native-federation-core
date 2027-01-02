import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DECLARED_CONFIG_VERSION } from '../config/with-native-federation.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import type { DeclaredFederationConfig } from '../domain/config/federation-config.contract.js';
import type { OutputFile } from '../domain/core/federation-info.contract.js';
import type { NFAdapterOptions } from '../domain/core/federation-options.contract.js';
import type { NFBuildAdapter } from '../domain/core/build-adapter.contract.js';
import type { FederationBuilder } from './federation-builder.js';
import { createFakeBuildAdapter } from './build/__test-helpers__/fake-build-adapter.js';
import { standInAnalyzer, standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import type { ModuleAnalyzer } from '../domain/core/analyzer.contract.js';

// The documented entry: init -> build -> build({ modifiedFiles }), with only the bundler faked. What
// an adapter actually calls; the chunks spec skips init.

let workspaceRoot: string;

// The config file evaluates to a declared config directly (no withNativeFederation import, so the
// temp workspace needs no node_modules).
function writeConfig(config: Partial<DeclaredFederationConfig>) {
  const full = {
    $version: DECLARED_CONFIG_VERSION,
    name: 'mfe1',
    exposes: { './Home': { file: './src/home.ts' } },
    shared: {},
    chunks: false,
    externals: [],
    platform: 'browser',
    chunkFiles: { prefix: 'chunk-', relative: true },
    features: {
      integrityHashes: false,
      strictImports: true,
    },
    ...config,
  };
  fs.writeFileSync(
    path.join(workspaceRoot, 'federation.config.mjs'),
    `export default ${JSON.stringify(full)};`
  );
}

describe('federationBuilder: init, build, rebuild on the real path', () => {
  beforeEach(() => {
    vi.resetModules();
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-init-'));
    fs.mkdirSync(path.join(workspaceRoot, 'src'));
    fs.writeFileSync(path.join(workspaceRoot, 'src/home.ts'), 'export const home = 1;\n');
    for (const level of ['info', 'notice', 'measure', 'warn', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  const options = (overrides: Partial<NFAdapterOptions> = {}): NFAdapterOptions => ({
    workspaceRoot,
    outputPath: 'dist',
    federationConfig: 'federation.config.mjs',
    ...standInOptions(nodeIo),
    cacheRoot: '.cache',
    ...overrides,
  });

  it('builds in full, then rebuilds, and publishes what fb holds', async () => {
    writeConfig({ externals: ['host-sdk'], version: '1.2.3' });
    const { federationBuilder } = await import('./federation-builder.js');
    const home = path.join(workspaceRoot, 'src/home.ts');
    const adapter = Object.assign(createFakeBuildAdapter({ io: nodeIo, inputs: () => [home] }), {
      externals: ['dev-client'],
    });

    const fb = await federationBuilder.init({ options: options(), adapter });
    await fb.build();
    const setupsAfterFullBuild = adapter.calls.setup.length;
    await fb.build({ modifiedFiles: [path.join(workspaceRoot, 'src/home.ts')] });

    // A rebuild reuses the contexts the full build set up.
    expect(setupsAfterFullBuild).toBeGreaterThan(0);
    expect(adapter.calls.setup).toHaveLength(setupsAfterFullBuild);
    expect(adapter.calls.build.at(-1)!.modifiedFiles).toEqual([
      path.join(workspaceRoot, 'src/home.ts'),
    ]);

    const published = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, 'dist/remoteEntry.json'), 'utf-8')
    );
    expect(fb.federationInfo).toEqual(published);
    expect(fb.federationInfo.name).toBe('mfe1');
    expect(published.version).toBe('1.2.3');

    // The adapter's externals reach the config once, next to the user's.
    expect(fb.config.externals).toEqual(['host-sdk', 'dev-client']);
    expect(fb.bareImports).toEqual(expect.arrayContaining(['host-sdk', 'dev-client']));

    // The cache root is resolved against the workspace and scoped by the config's name.
    expect(fs.existsSync(path.join(workspaceRoot, '.cache', 'mfe1'))).toBe(true);
    expect(fb.options).toMatchObject({ workspaceRoot, outputPath: 'dist' });
    expect(fb.options).not.toHaveProperty('federationCache');
    expect(fb.options).not.toHaveProperty('adapter');
  });

  it('builds a host that shares and exposes nothing into a folder that does not exist', async () => {
    writeConfig({ exposes: {} });
    const { federationBuilder } = await import('./federation-builder.js');
    const fb = await federationBuilder.init({
      options: options({ outputPath: 'dist/app' }),
      adapter: createFakeBuildAdapter({ io: nodeIo }),
    });

    await fb.build();

    expect(nodeIo.isFile(path.join(workspaceRoot, 'dist/app/remoteEntry.json'))).toBe(true);
  });

  // Before the config is read: the workspace has none here.
  it.each([
    ['sharedCacheKey', {}, 'The build adapter must implement sharedCacheKey.'],
    [
      'the rename, for externalsCacheKey',
      { externalsCacheKey: { adapter: 'fake' } },
      'which was renamed to sharedCacheKey',
    ],
  ])('rejects an adapter without sharedCacheKey, naming %s', async (_, key, error) => {
    const { federationBuilder } = await import('./federation-builder.js');
    const { sharedCacheKey: _key, ...keyless } = createFakeBuildAdapter();
    const adapter = { ...keyless, ...key } as unknown as NFBuildAdapter;

    await expect(federationBuilder.init({ options: options(), adapter })).rejects.toThrow(error);
  });

  // Both builders build one app at the same time, each with an adapter, cache root and output path
  // of its own.
  it('keeps overlapping builds of two builders on their own adapters', async () => {
    writeConfig({ shared: { custom: { tiny: { entryPoint: 'src/tiny.js', version: '1.0.0' } } } });
    fs.writeFileSync(path.join(workspaceRoot, 'src/home.ts'), `import 'tiny';\n`);
    fs.writeFileSync(path.join(workspaceRoot, 'src/tiny.js'), 'export {};\n');
    const { federationBuilder } = await import('./federation-builder.js');
    const modifiedFiles = [path.join(workspaceRoot, 'src/home.ts')];

    const start = async (name: string) => {
      fs.mkdirSync(path.join(workspaceRoot, `dist-${name}`));
      const adapter = createFakeBuildAdapter({ io: nodeIo, inputs: () => modifiedFiles });
      const fb = await federationBuilder.init({
        options: options({ outputPath: `dist-${name}`, cacheRoot: `.cache-${name}` }),
        adapter,
      });
      return { fb, calls: adapter.calls };
    };
    const a = await start('a');
    const b = await start('b');
    const folders = ({ calls }: typeof a) =>
      calls.setup.map(s => path.relative(workspaceRoot, s.options.outdir).split(path.sep)[0]);

    await Promise.all([a.fb.build(), b.fb.build()]);
    expect(folders(a)).toEqual(['.cache-a', 'dist-a']);
    expect(folders(b)).toEqual(['.cache-b', 'dist-b']);

    await Promise.all([a.fb.build({ modifiedFiles }), b.fb.build({ modifiedFiles })]);
    expect(a.calls.build).toHaveLength(3);
    expect(b.calls.build).toHaveLength(3);

    await a.fb.close();
    expect(a.calls.dispose).toContain(undefined);
    expect(b.calls.dispose).not.toContain(undefined);
  });

  describe('releases the analyzer', () => {
    // A shared package makes init walk, and so open the analyzer.
    const start = async (
      members: Partial<ModuleAnalyzer> = {},
      disposeAdapter = async (): Promise<void> => undefined
    ) => {
      writeConfig({
        shared: { custom: { tiny: { entryPoint: 'src/tiny.js', version: '1.0.0' } } },
      });
      fs.writeFileSync(path.join(workspaceRoot, 'src/tiny.js'), 'export {};\n');
      const { federationBuilder } = await import('./federation-builder.js');
      const dispose = vi.fn(async () => undefined);
      const analyzer = async () => ({ ...standInAnalyzer(nodeIo), dispose, ...members });
      const adapter = Object.assign(createFakeBuildAdapter({ io: nodeIo }), {
        dispose: disposeAdapter,
      });
      return { init: federationBuilder.init({ options: options({ analyzer }), adapter }), dispose };
    };

    it('on close, not before', async () => {
      const { init, dispose } = await start();
      const fb = await init;
      expect(dispose).not.toHaveBeenCalled();
      await fb.close();
      expect(dispose).toHaveBeenCalledOnce();
    });

    it('on close, also when the adapter fails to dispose', async () => {
      const { init, dispose } = await start({}, () => Promise.reject(new Error('adapter')));
      const fb = await init;
      await expect(fb.close()).rejects.toThrow('adapter');
      expect(dispose).toHaveBeenCalledOnce();
    });

    it('when init fails after opening it', async () => {
      const imports = () => {
        throw new Error('walk');
      };
      const { init, dispose } = await start({ imports });
      await expect(init).rejects.toThrow('walk');
      expect(dispose).toHaveBeenCalledOnce();
    });

    it('after the adapter, and waits for it', async () => {
      const order: string[] = [];
      const slowly = (name: string) => async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        order.push(name);
      };
      const { init } = await start({ dispose: slowly('analyzer') }, slowly('adapter'));
      await (await init).close();
      expect(order).toEqual(['adapter', 'analyzer']);
    });

    it('before a failed init rejects', async () => {
      let released = false;
      const { init } = await start({
        imports: () => {
          throw new Error('walk');
        },
        dispose: async () => {
          await new Promise(resolve => setTimeout(resolve, 5));
          released = true;
        },
      });
      await expect(init).rejects.toThrow('walk');
      expect(released).toBe(true);
    });

    describe('and when that fails too', () => {
      const dispose = () => Promise.reject(new Error('analyzer'));

      it('fails init with its own error', async () => {
        const imports = () => {
          throw new Error('walk');
        };
        await expect((await start({ imports, dispose })).init).rejects.toThrow('walk');
      });

      it('fails close with the error of the adapter', async () => {
        const { init } = await start({ dispose }, () => Promise.reject(new Error('adapter')));
        await expect((await init).close()).rejects.toThrow('adapter');
      });

      it('fails close with its error when the adapter had none', async () => {
        const { init } = await start({ dispose });
        await expect((await init).close()).rejects.toThrow('analyzer');
      });
    });

    it('closes without a dispose member', async () => {
      const { init } = await start({ dispose: undefined });
      await expect((await init).close()).resolves.toBeUndefined();
    });

    it('fails init with what opening it throws', async () => {
      writeConfig({
        shared: { custom: { tiny: { entryPoint: 'src/tiny.js', version: '1.0.0' } } },
      });
      fs.writeFileSync(path.join(workspaceRoot, 'src/tiny.js'), 'export {};\n');
      const { federationBuilder } = await import('./federation-builder.js');
      const analyzer = () => Promise.reject(new Error('no compiler'));
      const adapter = createFakeBuildAdapter({ io: nodeIo });
      await expect(
        federationBuilder.init({ options: options({ analyzer }), adapter })
      ).rejects.toThrow('no compiler');
    });
  });

  it('builds what a fresh build does when saves overlap in a RebuildQueue', async () => {
    writeConfig({});
    const { federationBuilder } = await import('./federation-builder.js');
    const { RebuildQueue } = await import('./rebuild-queue.js');
    const home = path.join(workspaceRoot, 'src/home.ts');

    const start = async (name: string) => {
      fs.mkdirSync(path.join(workspaceRoot, name));
      const adapter = createFakeBuildAdapter({
        io: nodeIo,
        inputs: () => [home],
        contents: () => fs.readFileSync(home, 'utf-8'),
      });
      const build = adapter.build.bind(adapter);
      const load = { running: 0, max: 0 };
      adapter.build = async (...args) => {
        load.max = Math.max(load.max, ++load.running);
        await new Promise(resolve => setTimeout(resolve, 5));
        return build(...args).finally(() => load.running--);
      };
      const fb = await federationBuilder.init({
        options: options({ outputPath: name, cacheRoot: `.cache-${name}` }),
        adapter,
      });
      await fb.build();
      return { fb, load };
    };
    // Not the whole folder: a rebuild leaves the files of earlier builds in it.
    const published = (name: string, { outputFiles }: { outputFiles: readonly OutputFile[] }) =>
      ['remoteEntry.json', ...outputFiles.map(f => f.fileName)].map(file => [
        file,
        fs.readFileSync(path.join(workspaceRoot, name, file), 'utf-8'),
      ]);

    const { fb, load } = await start('watched');
    const queue = new RebuildQueue();
    const save = (text: string) => {
      fs.writeFileSync(home, text);
      return queue.track(async signal => {
        await fb.build({ modifiedFiles: [home], signal });
        return { success: true };
      });
    };
    const results = await Promise.all([1, 2, 3, 4].map(n => save(`export const home = ${n};\n`)));

    expect(load.max).toBe(1);
    expect(results.at(-1)).toEqual({ type: 'completed', result: { success: true } });
    const fresh = await start('fresh');
    expect(published('watched', fb)).toEqual(published('fresh', fresh.fb));
  });

  // Core loads a CommonJS package in Node to learn its names, and Node keeps what it loaded.
  describe('a CommonJS package that changes while the process runs', () => {
    const write = (file: string, text: string) => {
      const target = path.join(workspaceRoot, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    };
    const manifest = (version: string) =>
      JSON.stringify({ name: 'cjs', version, main: 'index.js' });

    const init = async (dir: string) => {
      write(`${dir}/package.json`, manifest('1.0.0'));
      write(`${dir}/index.js`, `module.exports = require('./lib');`);
      write(`${dir}/lib.js`, 'exports.foo = 1;');
      write('package.json', '{"dependencies":{"cjs":"^1.0.0"}}');
      write('src/home.ts', `import 'cjs';\n`);
      writeConfig({ shared: { packages: { cjs: {} } } });
      const { federationBuilder } = await import('./federation-builder.js');
      const adapter = createFakeBuildAdapter({ io: nodeIo });
      const sharedSetups = () => adapter.calls.setup.filter(c => c.options.kind === 'shared');
      return {
        sharedSetups,
        start: (name = 'a', overrides: Partial<NFAdapterOptions> = {}) => {
          fs.mkdirSync(path.join(workspaceRoot, `dist-${name}`), { recursive: true });
          return federationBuilder.init({
            options: options({
              outputPath: `dist-${name}`,
              cacheRoot: `.cache-${name}`,
              ...overrides,
            }),
            adapter,
          });
        },
        // Of the entry core wrote for the latest shared bundle.
        names: () => {
          const entry = fs.readFileSync(
            sharedSetups().at(-1)!.options.entryPoints[0]!.fileName,
            'utf-8'
          );
          return [...entry.matchAll(/ as (\w+)/g)].map(match => match[1]);
        },
      };
    };

    it('gets its new names on a rebuild, when it is linked', async () => {
      const { start, names } = await init('linked/cjs');
      fs.mkdirSync(path.join(workspaceRoot, 'node_modules'));
      fs.symlinkSync(
        path.join(workspaceRoot, 'linked/cjs'),
        path.join(workspaceRoot, 'node_modules/cjs'),
        'junction'
      );
      // The same time before and after the edit, so only modifiedFiles tells that the file changed.
      const lib = path.join(workspaceRoot, 'linked/cjs/lib.js');
      fs.utimesSync(lib, 1, 1);
      const fb = await start('a', { dev: true });
      await fb.build();
      expect(names()).toEqual(['foo']);

      write('linked/cjs/lib.js', 'exports.foo = 1; exports.added = 2;');
      fs.utimesSync(lib, 1, 1);
      await fb.build({ modifiedFiles: [lib] });
      expect(names()).toEqual(['foo', 'added']);
    });

    it('gets its new names on a second init, after an upgrade in place', async () => {
      const { start, names } = await init('node_modules/cjs');
      await (await start()).build();
      expect(names()).toEqual(['foo']);

      write('node_modules/cjs/package.json', manifest('1.1.0'));
      write('node_modules/cjs/lib.js', 'exports.foo = 1; exports.added = 2;');
      await (await start()).build();
      expect(names()).toEqual(['foo', 'added']);
    });

    // Node keeps resolving './lib' to lib.js, and only a new process does not.
    it('does not cache the old names it gets when an inner file moved', async () => {
      const { start, names, sharedSetups } = await init('node_modules/cjs');
      const { logger } = await import('../utils/logger.js');
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      await (await start()).build();
      await (await start()).build();
      expect(sharedSetups()).toHaveLength(1);

      fs.rmSync(path.join(workspaceRoot, 'node_modules/cjs/lib.js'));
      write('node_modules/cjs/package.json', manifest('1.1.0'));
      write('node_modules/cjs/lib/index.js', 'exports.foo = 1; exports.added = 2;');
      for (const setups of [2, 3]) {
        await (await start()).build();
        expect(names()).toEqual(['foo']);
        expect(sharedSetups()).toHaveLength(setups);
      }
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('restart the process'));
    });

    // Each package is a bundle of its own, and they share one run.
    it('loads a file two packages share once', async () => {
      const { start } = await init('node_modules/cjs');
      const key = JSON.stringify(workspaceRoot);
      write('node_modules/cjs/lib.js', `globalThis[${key}] = (globalThis[${key}] ?? 0) + 1;`);
      write('node_modules/other/package.json', '{"name":"other","version":"1.0.0"}');
      write('node_modules/other/index.js', `exports.lib = require('../cjs/lib');`);
      write('src/home.ts', `import 'cjs'; import 'other';\n`);
      writeConfig({ shared: { packages: { cjs: {}, other: {} } } });

      await (await start()).build();
      expect((globalThis as Record<string, unknown>)[workspaceRoot]).toBe(1);
    });
  });

  // What the adapter reported for the exposed bundle, replaced by the rebuild.
  it('serves the latest inputs as fb.inputs', async () => {
    writeConfig({});
    const { federationBuilder } = await import('./federation-builder.js');
    let round = 0;
    const adapter = createFakeBuildAdapter({
      io: nodeIo,
      inputs: () => [path.join(workspaceRoot, `src/home.${round}.ts`)],
    });

    const fb = await federationBuilder.init({ options: options(), adapter });
    await fb.build();
    expect(fb.inputs).toEqual([path.join(workspaceRoot, 'src/home.0.ts')]);

    round = 1;
    await fb.build({ modifiedFiles: [path.join(workspaceRoot, 'src/home.ts')] });
    expect(fb.inputs).toEqual([path.join(workspaceRoot, 'src/home.1.ts')]);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('boom')), 'boom'],
    ['is aborted', (abort: () => void) => abort(), 'Aborted after bundle'],
  ])('keeps fb.inputs and fb.outputFiles when a later full build %s', async (_, act, error) => {
    writeConfig({});
    const { federationBuilder } = await import('./federation-builder.js');
    const { logger } = await import('../utils/logger.js');
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const home = path.join(workspaceRoot, 'src/home.ts');
    const adapter = createFakeBuildAdapter({ io: nodeIo, inputs: () => [home] });
    const fb = await federationBuilder.init({ options: options(), adapter });
    await fb.build();
    const { inputs, outputFiles } = fb;
    const controller = new AbortController();
    const build = adapter.build.bind(adapter);
    vi.spyOn(adapter, 'build').mockImplementationOnce(async (name, opts) => {
      await act(() => controller.abort());
      return build(name, opts);
    });

    await expect(fb.build({ signal: controller.signal })).rejects.toThrow(error);

    expect(inputs).toEqual([home]);
    expect(fb.inputs).toEqual(inputs);
    expect(outputFiles).not.toEqual([]);
    expect(fb.outputFiles).toEqual(outputFiles);
  });

  // strictImports fails a build only until the builder's first success. Two inits: a build that
  // throws leaves the next one the first again. The logger is the one the freshly imported builder
  // logs through.
  describe('an import remoteEntry.json does not publish', () => {
    const unpublished = 'import "left-pad";\n';

    it('fails the full build', async () => {
      writeConfig({});
      const { federationBuilder } = await import('./federation-builder.js');
      const { logger } = await import('../utils/logger.js');
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const adapter = createFakeBuildAdapter({ io: nodeIo, contents: () => unpublished });

      const fb = await federationBuilder.init({ options: options(), adapter });

      await expect(fb.build()).rejects.toThrow(
        /^1 bare import\(s\) cannot be resolved from remoteEntry.json \(features\.strictImports; set it to false to only warn\)\. See the errors above\.$/
      );
      expect(error).toHaveBeenCalledWith(expect.stringContaining("'left-pad' will not resolve"));
      expect(fs.existsSync(path.join(workspaceRoot, 'dist/remoteEntry.json'))).toBe(false);

      // The failed build left no full build behind, so the next one is full and fails again; a
      // rebuild would only warn.
      await expect(
        fb.build({ modifiedFiles: [path.join(workspaceRoot, 'src/home.ts')] })
      ).rejects.toThrow(/cannot be resolved from remoteEntry.json/);
    });

    it.each([
      ['a rebuild', () => ({ modifiedFiles: [path.join(workspaceRoot, 'src/home.ts')] })],
      ['a later full build', () => ({})],
    ])('only warns on %s', async (_, build) => {
      writeConfig({});
      const { federationBuilder } = await import('./federation-builder.js');
      const { logger } = await import('../utils/logger.js');
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      let contents = 'export {};\n';
      const adapter = createFakeBuildAdapter({
        io: nodeIo,
        contents: () => contents,
        inputs: () => [path.join(workspaceRoot, 'src/home.ts')],
      });

      const fb = await federationBuilder.init({ options: options(), adapter });
      await fb.build();
      contents = unpublished;
      await fb.build(build());

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'left-pad' will not resolve"));
    });

    // Or one half-written import would make every later save a full build that fails.
    it('only warns on the full build that repeats a failed one', async () => {
      writeConfig({});
      const { federationBuilder } = await import('./federation-builder.js');
      const { logger } = await import('../utils/logger.js');
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      let contents = 'export {};\n';
      const adapter = createFakeBuildAdapter({ io: nodeIo, contents: () => contents });
      const fb = await federationBuilder.init({ options: options(), adapter });
      await fb.build();
      vi.spyOn(adapter, 'build').mockRejectedValueOnce(new Error('boom'));
      await expect(fb.build()).rejects.toThrow('boom');
      contents = unpublished;

      await fb.build({ modifiedFiles: [path.join(workspaceRoot, 'src/home.ts')] });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'left-pad' will not resolve"));
    });
  });
});

// `pnpm typecheck` enforces these; vitest runs them empty.
describe('federationBuilder: its types', () => {
  it('resolves to the builder, whose options hide the cache and the adapter', async () => {
    const { federationBuilder } = await import('./federation-builder.js');
    expectTypeOf(federationBuilder.init).returns.resolves.toEqualTypeOf<FederationBuilder>();
    expectTypeOf<FederationBuilder['options']>().not.toHaveProperty('federationCache');
    expectTypeOf<FederationBuilder['options']>().not.toHaveProperty('adapter');
  });

  it('lets an adapter type extend NFBuildAdapter as an interface', () => {
    interface ExtendedAdapter extends NFBuildAdapter {
      readonly extra: string;
    }
    expectTypeOf<ExtendedAdapter>().toExtend<NFBuildAdapter>();
  });
});

// A rebuild calls build without setup, so a context keeps the resolver it was
// set up with. Core starts that resolver's session anew on every run, or it would answer from the
// barrel as the full build read it.
describe('federationBuilder: the mapping resolver across runs', () => {
  beforeEach(() => {
    vi.resetModules();
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-resolver-'));
    fs.mkdirSync(path.join(workspaceRoot, 'dist'));
    fs.mkdirSync(path.join(workspaceRoot, 'src'));
    fs.mkdirSync(path.join(workspaceRoot, 'libs/ui'), { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, 'src/home.ts'), 'export const home = 1;\n');
    fs.writeFileSync(path.join(workspaceRoot, 'libs/ui/package.json'), '{"version":"1.0.0"}');
    fs.writeFileSync(path.join(workspaceRoot, 'libs/ui/index.ts'), `export * from './a';\n`);
    fs.writeFileSync(path.join(workspaceRoot, 'libs/ui/a.ts'), 'export class A {}\n');
    fs.writeFileSync(path.join(workspaceRoot, 'libs/ui/b.ts'), 'export class B {}\n');
    for (const level of ['info', 'notice', 'measure', 'warn', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  // Shares every alias of a tsconfig that maps each import to its file.
  const init = async (sharedMappings: Record<string, string>) => {
    const paths = Object.fromEntries(
      Object.entries(sharedMappings).map(([file, key]) => [
        key,
        [path.relative(workspaceRoot, file)],
      ])
    );
    fs.writeFileSync(
      path.join(workspaceRoot, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { paths } })
    );
    // The exposed module imports every mapping, so the walk publishes them.
    fs.writeFileSync(
      path.join(workspaceRoot, 'src/home.ts'),
      Object.keys(paths)
        .map(key => `import '${key}';\n`)
        .join('') + 'export const home = 1;\n'
    );
    // A written config holds data only: the object fromTsConfig would read from those paths.
    writeConfig({
      sharedMappings: {
        packages: Object.fromEntries(
          Object.entries(paths).map(([key, [target]]) => [key, { entries: { [key]: target! } }])
        ),
      },
    });
    const { federationBuilder } = await import('./federation-builder.js');
    const adapter = createFakeBuildAdapter({ io: nodeIo });
    const fb = await federationBuilder.init({
      options: {
        workspaceRoot,
        outputPath: 'dist',
        federationConfig: 'federation.config.mjs',
        ...standInOptions(nodeIo, 'tsconfig.json'),
      },
      adapter,
    });
    return { fb, adapter };
  };

  it('answers from an edited barrel after fb.build({ modifiedFiles })', async () => {
    const barrel = path.join(workspaceRoot, 'libs/ui/index.ts');
    const { fb, adapter } = await init({ [barrel]: '@org/ui' });
    const app = path.join(workspaceRoot, 'src/home.ts');

    await fb.build();
    const exposed = adapter.calls.setup.find(c => c.options.kind === 'exposed')!;
    const resolve = exposed.options.resolveMappingImport!;
    expect(resolve(path.join(workspaceRoot, 'libs/ui/b'), app)).toBeNull();

    fs.writeFileSync(barrel, `export * from './a';\nexport * from './b';\n`);
    await fb.build({ modifiedFiles: [barrel] });

    expect(resolve(path.join(workspaceRoot, 'libs/ui/b'), app)).toBe('@org/ui');
  });

  // Each call starts a session of its own, so a resolver taken after an edit reads the edit while
  // one taken before keeps its first answer.
  it('hands out a fresh resolver per call', async () => {
    const barrel = path.join(workspaceRoot, 'libs/ui/index.ts');
    const { fb } = await init({ [barrel]: '@org/ui' });
    const app = path.join(workspaceRoot, 'src/home.ts');
    const b = path.join(workspaceRoot, 'libs/ui/b');

    const first = fb.createMappingImportResolver()!;
    expect(first(b, app)).toBeNull();
    fs.writeFileSync(barrel, `export * from './a';\nexport * from './b';\n`);
    const second = fb.createMappingImportResolver()!;

    expect(second(b, app)).toBe('@org/ui');
    expect(first(b, app)).toBeNull();
  });

  // main.ts runs before the import map exists, so a name would keep the page from starting.
  it("leaves the app's own files to the app build, but not to an exposed bundle", async () => {
    const config = path.join(workspaceRoot, 'src/config.ts');
    fs.writeFileSync(config, `export const config = {};\n`);
    fs.writeFileSync(path.join(workspaceRoot, 'package.json'), '{"version":"1.0.0"}');
    const { fb, adapter } = await init({ [config]: '@app/config' });
    const main = path.join(workspaceRoot, 'src/main.ts');

    await fb.build();
    const exposed = adapter.calls.setup.find(c => c.options.kind === 'exposed')!;

    expect(fb.createMappingImportResolver()!(config, main)).toBeNull();
    expect(exposed.options.resolveMappingImport!(config, main)).toBe('@app/config');
  });

  // An adapter installs no hook then, as it gives its bundles none.
  it('hands out none when nothing is mapped', async () => {
    const { fb, adapter } = await init({});

    await fb.build();

    expect(fb.createMappingImportResolver()).toBeUndefined();
    expect(adapter.calls.setup.map(c => c.options)).not.toContainEqual(
      expect.objectContaining({ resolveMappingImport: expect.anything() })
    );
  });
});
