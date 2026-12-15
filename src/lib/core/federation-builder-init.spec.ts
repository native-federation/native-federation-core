import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DECLARED_CONFIG_VERSION } from '../config/with-native-federation.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import type { DeclaredFederationConfig } from '../domain/config/federation-config.contract.js';
import type { NFAdapterOptions } from '../domain/core/federation-options.contract.js';
import { createFakeBuildAdapter } from './build/__test-helpers__/fake-build-adapter.js';
import { typescriptAnalysis, typescriptNavigator } from '../../typescript.js';

// The documented entry, unmocked: init -> build -> build({ modifiedFiles }), with only the bundler
// faked. federation-builder.spec.ts mocks normalize and both builds, and the chunks spec skips init,
// so this is the one row that runs what an adapter actually calls.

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
    // The fake adapter writes without creating folders.
    fs.mkdirSync(path.join(workspaceRoot, 'dist'));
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
    navigator: typescriptNavigator,
    analysis: typescriptAnalysis,
    cacheRoot: '.cache',
    ...overrides,
  });

  it('builds in full, then rebuilds, and publishes what fb holds', async () => {
    writeConfig({ externals: ['host-sdk'] });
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

    const { $version: _version, ...published } = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, 'dist/remoteEntry.json'), 'utf-8')
    );
    expect(fb.federationInfo).toEqual(published);
    expect(fb.federationInfo.name).toBe('mfe1');

    // The adapter's externals reach the config once, next to the user's.
    expect(fb.config.externals).toEqual(['host-sdk', 'dev-client']);
    expect(fb.bareImports).toEqual(expect.arrayContaining(['host-sdk', 'dev-client']));

    // The cache root is resolved against the workspace and scoped by the config's name.
    expect(fs.existsSync(path.join(workspaceRoot, '.cache', 'mfe1'))).toBe(true);
    expect(fb.options).toMatchObject({ workspaceRoot, outputPath: 'dist' });
    expect(fb.options).not.toHaveProperty('federationCache');
    expect(fb.options).not.toHaveProperty('adapter');
  });

  // Both builders build one app at the same time, each with an adapter, cache root and output path
  // of its own. The log is in call order, so it also shows that the builds really interleave.
  it('keeps overlapping builds of two builders on their own adapters', async () => {
    writeConfig({ shared: { custom: { tiny: { entryPoint: 'src/tiny.js', version: '1.0.0' } } } });
    fs.writeFileSync(path.join(workspaceRoot, 'src/home.ts'), `import 'tiny';\n`);
    fs.writeFileSync(path.join(workspaceRoot, 'src/tiny.js'), 'export {};\n');
    const { federationBuilder } = await import('./federation-builder.js');
    const home = path.join(workspaceRoot, 'src/home.ts');
    const log: string[] = [];

    const start = async (name: string) => {
      fs.mkdirSync(path.join(workspaceRoot, `dist-${name}`));
      const adapter = createFakeBuildAdapter({ io: nodeIo, inputs: () => [home] });
      const { setup, build, dispose } = adapter;
      const kinds = new Map<string, string>();
      adapter.setup = (bundle, opts) => {
        kinds.set(bundle, opts.kind);
        log.push(
          `${name} setup ${opts.kind} in ${path.relative(workspaceRoot, opts.outdir).split(path.sep)[0]}`
        );
        return setup(bundle, opts);
      };
      adapter.build = (bundle, opts) => {
        log.push(`${name} build ${kinds.get(bundle)}`);
        return build(bundle, opts);
      };
      adapter.dispose = bundle => {
        if (bundle === undefined) log.push(`${name} close`);
        return dispose(bundle);
      };
      return federationBuilder.init({
        options: options({ outputPath: `dist-${name}`, cacheRoot: `.cache-${name}` }),
        adapter,
      });
    };
    const a = await start('a');
    const b = await start('b');
    const logged = async (...runs: Promise<void>[]) => {
      await Promise.all(runs);
      return log.splice(0);
    };

    expect(await logged(a.build(), b.build())).toEqual([
      'a setup shared in .cache-a',
      'b setup shared in .cache-b',
      'a build shared',
      'b build shared',
      'a setup exposed in dist-a',
      'b setup exposed in dist-b',
      'a build exposed',
      'b build exposed',
    ]);
    const modifiedFiles = [home];
    expect(await logged(a.build({ modifiedFiles }), b.build({ modifiedFiles }))).toEqual([
      'a build exposed',
      'b build exposed',
    ]);
    expect(await logged(a.close())).toEqual(['a close']);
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

  // strictImports fails a full build only. Two inits: a full build that throws leaves no built
  // cache, so the next fb.build() would be a full build again. The logger is the one the freshly
  // imported builder logs through.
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

      // The failed build left no full build behind, so the next one is full and fails again; a
      // rebuild would only warn.
      await expect(
        fb.build({ modifiedFiles: [path.join(workspaceRoot, 'src/home.ts')] })
      ).rejects.toThrow(/cannot be resolved from remoteEntry.json/);
    });

    it('only warns on a rebuild', async () => {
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
      await fb.build({ modifiedFiles: [path.join(workspaceRoot, 'src/home.ts')] });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'left-pad' will not resolve"));
    });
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
        navigator: typescriptNavigator,
        analysis: typescriptAnalysis,
        tsConfig: 'tsconfig.json',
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
