import { sharedVersions } from '../config/share-utils.js';
import { versionMappingPackages } from '../config/mapping-version.js';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  normalizeFederationOptions,
  normalizeFederationOptionsCore as normalizeCore,
} from './normalize-options.js';
import { typescriptFactories } from '../typescript/__test-helpers__/typescript-providers.js';
import { typescriptAnalysis, typescriptNavigator } from '../../typescript.js';
import { getBareImports } from './build/get-bare-imports.js';
import { findUnresolvedImportsCore } from './output/validate-bare-imports.js';
import type { NFBuildAdapter } from '../domain/core/build-adapter.contract.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { versionFromPackageJsonCore } from '../config/version-from-package-json.js';
import { logger } from '../utils/logger.js';
import type {
  DeclaredFederationConfig,
  FederationConfig,
  MappingPackageConfig,
  NormalizedFederationConfig,
  SharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type {
  NFAdapterOptions,
  NormalizedFederationOptions,
} from '../domain/core/federation-options.contract.js';
import type { FederationCache } from '../domain/core/federation-cache.contract.js';
import type {
  PackageJsonDependenciesBuilder,
  TsConfigMappingsBuilder,
} from '../domain/config/config-builders.contract.js';
import type {
  DependencyConfig,
  SharedDependenciesConfig,
  NormalizedSharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type {
  ImportEdge,
  ModuleNavigator,
  ProviderOptions,
} from '../domain/core/providers.contract.js';
import { addSharedToCache } from './cache/federation-cache.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { helpersFor } from '../config/__test-helpers__/config-helpers.js';
import { DECLARED_CONFIG_VERSION, withNativeFederation } from '../config/with-native-federation.js';
import type * as processModule from 'process';

// The alias lookup reads cwd through a named import, which a spy on process.cwd never reaches.
const stubbedCwd = vi.hoisted(() => ({ path: undefined as string | undefined }));
vi.mock('process', async importOriginal => {
  const actual = await importOriginal<typeof processModule>();
  return { ...actual, cwd: () => stubbedCwd.path ?? actual.cwd() };
});

// Every row reads through the ./typescript providers over its own io, unless it passes its own.
const normalizeFederationOptionsCore: typeof normalizeCore = (deps, options, adapter) =>
  normalizeCore(deps, { ...typescriptFactories(deps.io), ...options }, adapter);

const CONFIG_PATH = path.join('/ws', 'federation.config.js');

const cacheRoot = '/cache';

const baseOptions: NFAdapterOptions = {
  workspaceRoot: '/ws',
  outputPath: 'dist',
  federationConfig: 'federation.config.js',
};

function makeConfig(overrides: Partial<DeclaredFederationConfig> = {}): DeclaredFederationConfig {
  return {
    $version: DECLARED_CONFIG_VERSION,
    name: 'my-app',
    exposes: { './Comp': { file: './src/comp.ts' } },
    externals: [],
    platform: 'browser',
    chunkFiles: { prefix: 'chunk-', relative: true },
    features: {
      integrityHashes: false,
      strictImports: false,
    },
    ...overrides,
  };
}

const loaderFor = (config: DeclaredFederationConfig) => async () => config;

const ENTRY = path.join('/ws', 'src/comp.ts');

// The navigator an adapter passes, reading the aliases from `io` and answering the exposed
// entry's imports (specifier -> the file it resolves to) from `edges`.
function scanning(io: MemoryIo, edges: Record<string, string | null> = {}) {
  io.setFile(ENTRY, '');
  const imports = vi.fn((file: string): readonly ImportEdge[] =>
    file === ENTRY
      ? Object.entries(edges).map(([specifier, to]) => ({ specifier, file: to, kind: 'value' }))
      : []
  );
  const navigator = vi.fn(async (ctx: ProviderOptions): Promise<ModuleNavigator> => ({
    ...(await typescriptFactories(io).navigator(ctx)),
    imports,
  }));
  return { navigator, imports };
}

// The declared fields normalize carries over unchanged.
const carried = ({ $version: _version, ...fields }: DeclaredFederationConfig) => fields;

// The selection as specifier -> entry point, so an expectation reads like the alias it came from.
const entryPoints = ({ sharedMappings }: Pick<NormalizedFederationConfig, 'sharedMappings'>) =>
  Object.fromEntries(Object.values(sharedMappings).flatMap(pkg => Object.entries(pkg.entryPoints)));

// Every paths key of /ws/tsconfig.json, each a package of its own.
const allPaths = (io: MemoryIo) => helpersFor(io).fromTsConfig('tsconfig.json');

// The alias file the lookup finds for a workspace at `root`: `paths` key -> its one target.
// A target that names a module file exists, as a published mapping names a module on disk.
function withAliases(io: MemoryIo, aliases: Record<string, string>, root = '/ws'): MemoryIo {
  const paths = Object.fromEntries(Object.entries(aliases).map(([key, to]) => [key, [to]]));
  for (const to of Object.values(aliases)) {
    const file = path.join(root, to);
    if (!to.includes('*') && /\.[cm]?[jt]sx?$/.test(to) && !io.exists(file)) io.setFile(file, '');
  }
  return io
    .setFile(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0' }))
    .setFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths } }));
}

// The root package.json declares each name, and each is installed: a `shared` key that is not
// installed throws (D54).
const declaring = (io: MemoryIo, ...names: string[]): MemoryIo => {
  for (const name of names) {
    io.setFile(
      path.join('/ws/node_modules', name, 'package.json'),
      JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
    );
  }
  return io.setFile(
    path.join('/ws', 'package.json'),
    JSON.stringify({
      version: '1.0.0',
      dependencies: Object.fromEntries(names.map(name => [name, '^1.0.0'])),
    })
  );
};

// A reached package must be installed to be published: an uninstalled one is 'unresolved'.
const installing = (io: MemoryIo, ...names: string[]): MemoryIo => {
  for (const name of names) {
    io.setFile(
      path.join('/ws/node_modules', name, 'package.json'),
      JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
    ).setFile(path.join('/ws/node_modules', name, 'index.js'), '');
  }
  return io;
};

// The exposed module imports each specifier, so the walk reaches it.
const importing = (io: MemoryIo, specifiers: string[], root = '/ws'): MemoryIo =>
  io.setFile(
    path.join(root, 'src/comp.ts'),
    specifiers.map(specifier => `import '${specifier}';`).join('\n')
  );

describe('normalizeFederationOptionsCore', () => {
  it('throws when the federation config file does not exist', async () => {
    const io = createMemoryIo();
    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cacheRoot }
      )
    ).rejects.toThrow(/No federation config at/);
  });

  // A config another core copy's withNativeFederation built may have another shape.
  it.each([
    ['no format version', undefined],
    ["format 'v5-next.1'", 'v5-next.1'],
  ])('throws on a config with %s, naming the format this core reads', async (found, $version) => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const older = { ...makeConfig(), $version } as DeclaredFederationConfig;

    await expect(
      normalizeFederationOptionsCore({ io, loadConfig: loaderFor(older) }, baseOptions)
    ).rejects.toThrow(
      `${CONFIG_PATH} has ${found}, and this core reads '${DECLARED_CONFIG_VERSION}'. Another core ` +
        'copy behind @softarc/native-federation/config is the likely cause'
    );
  });

  it('throws on a config without a default export, naming the config file', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    await expect(
      normalizeFederationOptionsCore({ io, loadConfig: async () => undefined }, baseOptions)
    ).rejects.toThrow(`${CONFIG_PATH} has no default export`);
  });

  it('derives entryPoints from the loaded config', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const config = makeConfig();

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot }
    );

    expect(result.config).toEqual({ ...carried(config), shared: {}, sharedMappings: {} });
    expect(result.options.entryPoints).toEqual(['./src/comp.ts']);
  });

  // The builder reads when the build starts, from the run's workspace root.
  it.each<[string, ((io: MemoryIo) => DeclaredFederationConfig['version']) | undefined, unknown]>([
    ['a written version', () => '1.2.3', '1.2.3'],
    ['versionFromPackageJson()', io => versionFromPackageJsonCore(io, 'package.json'), '4.5.6'],
    ['no version', undefined, undefined],
  ])('resolves %s', async (_, version, expected) => {
    const io = createMemoryIo()
      .setFile(CONFIG_PATH, '')
      .setFile('/ws/package.json', JSON.stringify({ version: '4.5.6' }));
    const config = makeConfig(version ? { version: version(io) } : {});

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot }
    );

    expect(result.config.version).toBe(expected);
  });

  it('throws for a version builder that resolves to nothing', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const config = makeConfig({ version: { get: async () => undefined as never } });

    await expect(
      normalizeFederationOptionsCore({ io, loadConfig: loaderFor(config) }, baseOptions)
    ).rejects.toThrow(
      "'version' is an instance of Object whose get() resolved to undefined; 'version' takes a " +
        'string or versionFromPackageJson().'
    );
  });

  describe('project-scoped cachePath', () => {
    it('scopes the cache root to the project', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cacheRoot }
      );

      expect(result.federationCache.cachePath).toBe(path.join('/cache', 'my_app'));
    });

    it('derives the scoped path from the workspace when no cache root is passed', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        baseOptions
      );

      expect(result.federationCache.cachePath).toBe(
        path.join('/ws', 'node_modules/.cache/native-federation', 'my_app')
      );
    });

    // The config name is the one identity, so the cache folder cannot be set apart from it.
    it.each([
      ['missing', undefined],
      ['empty', ''],
    ])('throws when the config name is %s', async (_, name) => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');
      const config = makeConfig({ name: name as string });

      await expect(
        normalizeFederationOptionsCore(
          { io, loadConfig: loaderFor(config) },
          { ...baseOptions, cacheRoot }
        )
      ).rejects.toThrow(`Set \`name\` in ${CONFIG_PATH}`);
    });

    // These sanitize to an empty folder name, which would be the shared cache root itself: the
    // next purge of that root would delete every project's cache.
    it.each(['_', '@', '-'])('throws when the name %j leaves no folder name', async name => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      await expect(
        normalizeFederationOptionsCore(
          { io, loadConfig: loaderFor(makeConfig({ name })) },
          { ...baseOptions, cacheRoot }
        )
      ).rejects.toThrow(`\`name\` in ${CONFIG_PATH} names the project's cache folder`);
    });

    // A known limit, documented rather than checked: `name` must be unique per workspace.
    // The cold miss this causes is pinned in cache-persistence.spec.ts.
    it('gives two configs with one name the same cache folder', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const host = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig({ exposes: {} })) },
        { ...baseOptions, cacheRoot }
      );
      const remote = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cacheRoot }
      );

      expect(remote.federationCache.cachePath).toBe(host.federationCache.cachePath);
    });

    it('resolves a relative cacheRoot against the workspace root, not cwd', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cacheRoot: '.cache/nf' }
      );

      expect(result.federationCache.cachePath).toBe(path.join('/ws', '.cache/nf', 'my_app'));
    });

    // Core empties `<cacheRoot>/<name>` on a core upgrade, so at or above the workspace root that
    // folder could be a source folder (`shell/` for a config named shell).
    it.each(['.', '..', '/'])(
      'throws on the cacheRoot %j, the workspace root or above',
      async root => {
        const io = createMemoryIo().setFile(CONFIG_PATH, '');

        await expect(
          normalizeFederationOptionsCore(
            { io, loadConfig: loaderFor(makeConfig()) },
            { ...baseOptions, cacheRoot: root }
          )
        ).rejects.toThrow(`cacheRoot '${root}' is the workspace root or a folder above it`);
      }
    );

    // The guard compares spellings, so a differently cased cacheRoot is moved to its on-disk
    // spelling first, as the workspace root is. A symlinked spelling is not resolved.
    it.each([
      ['the workspace root', '/ws', '/WS', '/ws'],
      ['a folder above the workspace root', '/home/x/ws', '/HOME/x', '/home/x'],
    ])('throws on %s spelled in another letter case', async (_, workspaceRoot, root, onDisk) => {
      const io = createMemoryIo()
        .setDiskCase(root, path.resolve(onDisk))
        .setFile(path.join(workspaceRoot, 'federation.config.js'), '');

      await expect(
        normalizeFederationOptionsCore(
          { io, loadConfig: loaderFor(makeConfig()) },
          { ...baseOptions, workspaceRoot, cacheRoot: root }
        )
      ).rejects.toThrow(`cacheRoot '${root}' is the workspace root or a folder above it`);
    });

    it('accepts a cacheRoot inside the workspace', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cacheRoot: '.nf-cache' }
      );

      expect(result.federationCache.cachePath).toBe(path.join('/ws', '.nf-cache', 'my_app'));
    });

    // A builder's first build is a full build on the cache its init normalized, so nothing a
    // build wrote may leak into the next init.
    it('creates a new, empty cache on every normalize', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');
      const normalize = () =>
        normalizeFederationOptionsCore(
          { io, loadConfig: loaderFor(makeConfig()) },
          { ...baseOptions, cacheRoot }
        );

      const first = await normalize();
      addSharedToCache(first.federationCache, 'vendor-bundle', {
        entries: { a: { a: 'a.js' } },
        outputFiles: [{ fileName: 'a.js', platform: 'browser' }],
      });
      const second = await normalize();

      expect(second.federationCache).not.toBe(first.federationCache);
      expect(second.federationCache).toEqual({
        cachePath: path.join('/cache', 'my_app'),
      });
    });

    // The scoped folder lives on the cache; one name cannot mean both the root and the folder.
    it('keeps cacheRoot out of the normalized options', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cacheRoot }
      );

      expect(result.options).not.toHaveProperty('cacheRoot');
      expect(result.options).not.toHaveProperty('cache');
    });
  });

  it('loads the config through the injected ConfigLoader (no disk import)', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const loadConfig = vi.fn(async () => makeConfig({ name: 'custom' }));

    await normalizeFederationOptionsCore({ io, loadConfig }, { ...baseOptions, cacheRoot });

    expect(loadConfig).toHaveBeenCalledWith(CONFIG_PATH);
  });

  // A relative root would otherwise travel on into every path the scan and the providers read.
  it('resolves a relative workspace root against cwd once', async () => {
    const root = path.resolve('ws');
    const io = createMemoryIo().setFile(path.join(root, 'federation.config.js'), '');
    const loadConfig = vi.fn(async () => makeConfig());

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig },
      { ...baseOptions, workspaceRoot: 'ws', cacheRoot }
    );

    expect(loadConfig).toHaveBeenCalledWith(path.join(root, 'federation.config.js'));
    expect(result.options.workspaceRoot).toBe(root);
  });

  describe('shared', () => {
    const WS = path.resolve('/ws');
    const AUTO = { singleton: true, strictVersion: true, requiredVersion: 'auto' } as const;

    const installed = (io: MemoryIo, dir: string, version: string) =>
      io
        .setFile(
          path.join(dir, 'package.json'),
          JSON.stringify({ name: path.basename(dir), version, main: 'index.js' })
        )
        .setFile(path.join(dir, 'index.js'), '');

    // The exposed module imports every package these rows declare, so the walk reaches them.
    const normalizedShared = async (io: MemoryIo, config: DeclaredFederationConfig, root = WS) => {
      io.setFile(
        path.join(root, 'src/comp.ts'),
        ['rxjs', 'tslib', 'ws', 'lib'].map(name => `import '${name}';`).join('\n')
      );
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      return (
        await normalizeFederationOptionsCore(
          { io, loadConfig: loaderFor(config) },
          { ...baseOptions, workspaceRoot: root, cacheRoot }
        )
      ).config.shared;
    };
    // As their records name them.
    const versioned = (io: MemoryIo, shared: NormalizedSharedDependenciesConfig) =>
      Object.entries(shared).map(([name, pkg]) => ({
        ...pkg,
        ...sharedVersions(name, pkg, createPackageJsonRepository(io)),
      }));

    // core#251: read against cwd, it would read another folder's dependencies.
    it('reads a relative file against the workspace root', async () => {
      const io = createMemoryIo()
        .setFile(path.join(WS, 'federation.config.js'), '')
        .setFile(path.join(WS, 'package.json'), '{}')
        .setFile(
          path.join(WS, 'apps/shell/package.json'),
          JSON.stringify({ dependencies: { rxjs: '^7.0.0' } })
        );
      installed(io, path.join(WS, 'node_modules/rxjs'), '7.8.1');
      const { fromPackageJson } = helpersFor(io);

      const shared = await normalizedShared(
        io,
        makeConfig({ shared: fromPackageJson('apps/shell/package.json', AUTO) })
      );

      expect(shared['rxjs']).toMatchObject({
        requiredVersion: { declared: '^7.0.0' },
        packageJson: path.join(WS, 'node_modules/rxjs/package.json'),
      });
    });

    it.each([
      ['its own install', true, '7.5.2', path.resolve('/other')],
      ["the root's install without one", false, '7.8.1', WS],
    ])(
      'reads an absolute file outside the workspace root, with %s',
      async (_, own, version, at) => {
        const other = path.resolve('/other');
        const io = createMemoryIo()
          .setFile(path.join(WS, 'federation.config.js'), '')
          .setFile(
            path.join(other, 'package.json'),
            JSON.stringify({ dependencies: { rxjs: '^7.5.0' } })
          );
        if (own) installed(io, path.join(other, 'node_modules/rxjs'), '7.5.2');
        installed(io, path.join(WS, 'node_modules/rxjs'), '7.8.1');
        const { fromPackageJson } = helpersFor(io);

        const shared = await normalizedShared(
          io,
          makeConfig({ shared: fromPackageJson(path.join(other, 'package.json'), AUTO) })
        );

        expect(versioned(io, shared)[0]).toMatchObject({
          requiredVersion: '^7.5.0',
          version,
          packageJson: path.join(at, 'node_modules/rxjs/package.json'),
        });
      }
    );

    // Several remotes built in one process: nothing is read while a config evaluates, and get()
    // takes the root it reads against, so nothing global can carry one build's root into the other.
    it('gives two parallel normalizes on different roots their own dependencies', async () => {
      const io = createMemoryIo();
      for (const [root, range, version] of [
        ['/a', '^1.0.0', '1.0.0'],
        ['/b', '^2.0.0', '2.0.0'],
      ] as const) {
        io.setFile(path.join(root, 'federation.config.js'), '').setFile(
          path.join(root, 'package.json'),
          JSON.stringify({ dependencies: { rxjs: range } })
        );
        installed(io, path.join(root, 'node_modules/rxjs'), version);
      }
      const config = makeConfig({ shared: helpersFor(io).fromPackageJson('package.json', AUTO) });

      const [a, b] = await Promise.all([
        normalizedShared(io, config, path.resolve('/a')),
        normalizedShared(io, config, path.resolve('/b')),
      ]);

      expect([a['rxjs']?.requiredVersion, b['rxjs']?.requiredVersion]).toEqual([
        { declared: '^1.0.0' },
        { declared: '^2.0.0' },
      ]);
    });

    // The loaded config is the config module's cached default export: a rebuild reads it again.
    it('reads a declaration twice to equal results, leaving it as it was', async () => {
      const io = createMemoryIo()
        .setFile(path.join(WS, 'federation.config.js'), '')
        .setFile(
          path.join(WS, 'package.json'),
          JSON.stringify({ dependencies: { rxjs: '^7.0.0', other: '^1.0.0' } })
        );
      installed(io, path.join(WS, 'node_modules/rxjs'), '7.8.1');
      const builder = helpersFor(io)
        .fromPackageJson('package.json', AUTO)
        .only(['rxjs'])
        .patch(['rxjs'], { singleton: false });
      const config = makeConfig({ shared: builder });

      const first = await normalizedShared(io, config);
      const second = await normalizedShared(io, config);

      expect(second).toEqual(first);
      expect(Object.keys(first)).toEqual(['rxjs']);
      expect(config.shared).toBe(builder);
    });

    // Watch mode normalizes again after a package.json edit; a cached read would miss it.
    it('sees a dependency added to package.json between two normalizes', async () => {
      const pkg = path.join(WS, 'package.json');
      const io = createMemoryIo()
        .setFile(path.join(WS, 'federation.config.js'), '')
        .setFile(pkg, JSON.stringify({ dependencies: { rxjs: '^7.0.0' } }));
      installed(io, path.join(WS, 'node_modules/rxjs'), '7.8.1');
      installed(io, path.join(WS, 'node_modules/tslib'), '2.6.0');
      const config = makeConfig({ shared: helpersFor(io).fromPackageJson('package.json', AUTO) });

      const first = await normalizedShared(io, config);
      io.setFile(pkg, JSON.stringify({ dependencies: { rxjs: '^7.0.0', tslib: '^2.0.0' } }));
      const second = await normalizedShared(io, config);

      expect(Object.keys(first)).toEqual(['rxjs']);
      expect(Object.keys(second).sort()).toEqual(['rxjs', 'tslib']);
    });

    // Anything with a `get` function is taken for a builder; what it resolves to must be the object.
    it("throws for a get() that does not resolve to the object, such as a Map's", async () => {
      const io = createMemoryIo().setFile(path.join(WS, 'federation.config.js'), '');

      await expect(
        normalizedShared(
          io,
          makeConfig({ shared: new Map() as unknown as SharedDependenciesConfig })
        )
      ).rejects.toThrow(
        "'shared' is an instance of Map whose get() resolved to undefined; 'shared' takes " +
          "{ packages, custom } or a builder such as fromPackageJson('package.json')."
      );
    });

    it("calls a builder's get() once per normalize, with the root in its on-disk spelling", async () => {
      const misCased = path.resolve('/WS');
      const io = createMemoryIo()
        .setDiskCase(misCased, WS)
        .setFile(path.join(WS, 'federation.config.js'), '');
      const get = vi.fn(async () => ({ packages: {} }));

      await normalizedShared(io, makeConfig({ shared: { get } }), misCased);

      expect(get.mock.calls).toEqual([[{ workspaceRoot: WS, readAliases: expect.any(Function) }]]);
    });

    // One path through normalize: a builder, what its get() returns, and the same object written
    // by hand publish the same.
    describe('a builder and the object it stands for', () => {
      const io = () => {
        const memory = createMemoryIo()
          .setFile(path.join(WS, 'federation.config.js'), '')
          .setFile(
            path.join(WS, 'package.json'),
            JSON.stringify({ dependencies: { rxjs: '~7.5.0', ws: 'workspace:*', exact: '1.0.0' } })
          )
          .setFile(
            path.join(WS, 'vendor/lib/package.json'),
            JSON.stringify({ name: 'lib', version: '2.3.4', main: 'index.js' })
          )
          .setFile(path.join(WS, 'vendor/lib/index.js'), '');
        installed(memory, path.join(WS, 'node_modules/rxjs'), '7.8.1');
        installed(memory, path.join(WS, 'node_modules/exact'), '1.0.0');
        return installed(memory, path.join(WS, 'node_modules/ws'), '0.3.0');
      };

      // The hand-written side is what a user would write: the builder writes in only a declared
      // range semver reads, and `{ range }` never reads it.
      it.each<
        [
          string,
          (builder: PackageJsonDependenciesBuilder) => PackageJsonDependenciesBuilder,
          Record<string, DependencyConfig>,
        ]
      >([
        ['a protocol value', builder => builder.only(['ws']), { ws: {} }],
        [
          'a declared exact version',
          builder => builder.only(['exact']),
          { exact: { requiredVersion: '1.0.0' } },
        ],
        [
          'a { range }',
          builder => builder.only(['rxjs']).patch(['rxjs'], { requiredVersion: { range: '^' } }),
          { rxjs: { requiredVersion: { range: '^' } } },
        ],
        [
          'a placed .override',
          builder => builder.only([]).override({ lib: { packageJson: 'vendor/lib/package.json' } }),
          { lib: { packageJson: 'vendor/lib/package.json' } },
        ],
      ])('publishes the same for %s', async (_, chain, packages) => {
        const memory = io();
        const builder = chain(helpersFor(memory).fromPackageJson('package.json', {}));
        const written = await builder.get({ workspaceRoot: WS });

        const [fromBuilder, fromGet, fromLiteral] = await Promise.all(
          [builder, written, { packages }].map(shared =>
            normalizedShared(memory, makeConfig({ shared }))
          )
        );

        expect(fromGet).toEqual(fromBuilder);
        // Only the builder knows what package.json declares; what it gives is the same.
        expect(versioned(memory, fromLiteral!)).toEqual(versioned(memory, fromBuilder!));
      });
    });
  });

  it('prunes unused shared deps through the navigator', async () => {
    const io = installing(
      declaring(
        withAliases(
          createMemoryIo().setFile(CONFIG_PATH, '').setFile(path.join('/ws', 'libs/ui/x.ts'), ''),
          { '@org/ui/x': 'libs/ui/x.ts' }
        ),
        'keep',
        'drop'
      ),
      'keep'
    );
    const config = makeConfig({
      // Only the keys matter to the prune.
      shared: { packages: { keep: {}, drop: {} } },
      sharedMappings: allPaths(io),
    });
    // Only "keep" is imported, plus a mapping.
    const { navigator, imports } = scanning(io, {
      keep: null,
      '@org/ui/x': path.join('/ws', 'libs/ui/x.ts'),
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot, navigator }
    );

    expect(imports).toHaveBeenCalledWith(ENTRY, expect.anything());
    expect(Object.keys(result.config.shared)).toEqual(['keep']);
    expect(entryPoints(result.config)).toEqual({ '@org/ui/x': '/ws/libs/ui/x.ts' });
  });

  // D70: the runtime forms one pool per scope, so one label in two scopes is two pools.
  describe('a pool label in two share scopes', () => {
    afterEach(() => vi.restoreAllMocks());

    // a and b are imported; c is declared but never reached, so the prune drops it.
    const warnings = async (
      shared: Record<string, DependencyConfig>,
      overrides: Partial<DeclaredFederationConfig> = {}
    ) => {
      const io = installing(
        declaring(createMemoryIo().setFile(CONFIG_PATH, ''), 'a', 'b', 'c'),
        'a',
        'b'
      );
      const { navigator } = scanning(io, { a: null, b: null });
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig({ shared: { packages: shared }, ...overrides })) },
        { ...baseOptions, cacheRoot, navigator }
      );
      return warn.mock.calls.map(([message]) => message);
    };

    it('warns once, naming the packages', async () => {
      expect(
        await warnings({ a: { pool: 'p', shareScope: 'x' }, b: { build: 'pool', pool: 'p' } })
      ).toEqual([
        "Packages 'a', 'b' share pool 'p' but not a shareScope, so the runtime makes one pool " +
          'per scope. Give them one shareScope.',
      ]);
    });

    it('stays quiet when the package in the other scope is pruned', async () => {
      expect(await warnings({ a: { pool: 'p' }, c: { pool: 'p', shareScope: 'x' } })).toEqual([]);
    });

    it.each([
      ['unset and an empty scope', { pool: 'p' }, { pool: 'p', shareScope: '' }, {}],
      ['one scope', { pool: 'p', shareScope: 'x' }, { pool: 'p', shareScope: 'x' }, {}],
      [
        'an inherited and an explicit scope',
        { pool: 'p' },
        { pool: 'p', shareScope: 'x' },
        { shareScope: 'x' },
      ],
    ] as const)('stays quiet for %s', async (_, a, b, overrides) => {
      expect(await warnings({ a, b }, overrides)).toEqual([]);
    });
  });

  describe('build on shared mappings', () => {
    afterEach(() => vi.restoreAllMocks());

    const library = (name: string, cfg: Omit<MappingPackageConfig, 'entries'> = {}) => ({
      [`@org/${name}`]: { ...cfg, entries: { [`@org/${name}`]: `libs/${name}.ts` } },
    });
    // 'lib' is installed, and `imports` is what the exposed module imports.
    const normalized = async (
      imports: string[],
      mappings: SharedMappingsConfig['packages'],
      lib: DependencyConfig = {}
    ) => {
      const io = importing(
        installing(declaring(createMemoryIo().setFile(CONFIG_PATH, ''), 'lib'), 'lib'),
        imports
      );
      for (const name of ['a', 'b', 'c', 'd']) io.setFile(`/ws/libs/${name}.ts`, 'export {};');
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const { config } = await normalizeFederationOptionsCore(
        {
          io,
          loadConfig: loaderFor(
            makeConfig({
              exposes: { './comp': { file: 'src/comp.ts' } },
              shared: { packages: { lib } },
              sharedMappings: { packages: mappings },
            })
          ),
        },
        { ...baseOptions, cacheRoot }
      );
      return { config, warnings: warn.mock.calls.map(([message]) => message) };
    };

    it("gives 'all' to every mapping without a build, also when the one that sets it is pruned", async () => {
      const { config } = await normalized(['@org/a', '@org/b', '@org/c'], {
        ...library('a'),
        ...library('b', { build: 'package' }),
        ...library('c', { build: 'pool', pool: 'p' }),
        ...library('d', { build: 'all' }),
      });

      expect(
        Object.entries(config.sharedMappings).map(([name, { build }]) => [name, build])
      ).toEqual([
        ['@org/a', 'all'],
        ['@org/b', 'package'],
        ['@org/c', 'pool'],
      ]);
    });

    it('warns on a pool of shared packages and mappings, which build apart', async () => {
      const pool = { build: 'pool', pool: 'p' } as const;
      const { warnings } = await normalized(['lib', '@org/a'], library('a', pool), pool);

      expect(warnings).toEqual([
        "Shared packages 'lib' and mappings '@org/a' set build: 'pool' with pool 'p', but shared " +
          'packages and mappings are never built in one bundle; the label only groups them at ' +
          'runtime.',
      ]);
    });

    it.each<[string, DependencyConfig, Omit<MappingPackageConfig, 'entries'>]>([
      ['the labels alone', { pool: 'p' }, { pool: 'p' }],
      ['a label on the shared package', { pool: 'p' }, { build: 'pool', pool: 'p' }],
      ['a label on the mapping', { build: 'pool', pool: 'p' }, { pool: 'p' }],
      ["a label under 'all'", { build: 'pool', pool: 'p' }, { build: 'all', pool: 'p' }],
      ['two pools', { build: 'pool', pool: 'p' }, { build: 'pool', pool: 'q' }],
    ])('stays quiet for %s', async (_, lib, mapping) => {
      const { warnings } = await normalized(['lib', '@org/a'], library('a', mapping), lib);

      expect(warnings).toEqual([]);
    });

    it('warns on a label of a shared package and a mapping in two share scopes', async () => {
      const { warnings } = await normalized(
        ['lib', '@org/a'],
        library('a', { pool: 'p', shareScope: 'x' }),
        { pool: 'p' }
      );

      expect(warnings).toEqual([
        expect.stringMatching(/^Packages 'lib', '@org\/a' share pool 'p'/),
      ]);
    });
  });

  it('skips the walk when nothing is shared', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const { navigator } = scanning(io);
    const config = makeConfig({});

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot, navigator }
    );

    expect(navigator).not.toHaveBeenCalled();
    expect(result.config.shared).toEqual({});
    expect(entryPoints(result.config)).toEqual({});
  });

  it('still runs the scan when only shared mappings are configured', async () => {
    const io = withAliases(
      createMemoryIo().setFile(CONFIG_PATH, '').setFile(path.join('/ws', 'libs/ui/x.ts'), ''),
      { '@org/ui/*': 'libs/ui/*' }
    );
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const { navigator, imports } = scanning(io, {
      '@org/ui/x': path.join('/ws', 'libs/ui/x.ts'),
    });
    const config = makeConfig({
      sharedMappings: allPaths(io),
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot, navigator }
    );

    expect(imports).toHaveBeenCalled();
    expect(entryPoints(result.config)).toEqual({ '@org/ui/x': '/ws/libs/ui/x.ts' });
    vi.restoreAllMocks();
  });

  describe('resolved mapping entries', () => {
    const pkg = { singleton: true, strictVersion: true, shareScope: 'lib' };
    const patch = { singleton: false, strictVersion: false, shareScope: 'patch' };
    const file = (rel: string) => path.join('/ws', rel);

    // The entry imports every alias key, or only `imported` (specifier -> file, or a key).
    const normalizeMappings = async (
      aliases: Record<string, string>,
      mappings: (io: MemoryIo) => DeclaredFederationConfig['sharedMappings'] = allPaths,
      overrides: Partial<DeclaredFederationConfig> = {},
      imported: Record<string, string> | string[] = Object.keys(aliases)
    ) => {
      const io = withAliases(createMemoryIo().setFile(CONFIG_PATH, ''), aliases);
      const edges = Array.isArray(imported)
        ? Object.fromEntries(imported.map(key => [key, file(aliases[key]!)]))
        : Object.fromEntries(Object.entries(imported).map(([key, to]) => [key, file(to)]));
      // The libraries exist: the walk resolves a mapped specifier on disk.
      for (const to of Object.values(edges)) if (!io.exists(to)) io.setFile(to, '');
      const { navigator } = scanning(io, edges);
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      const config = makeConfig({ sharedMappings: mappings(io), ...overrides });
      return (
        await normalizeFederationOptionsCore(
          { io, loadConfig: loaderFor(config) },
          { ...baseOptions, cacheRoot, navigator }
        )
      ).config;
    };

    afterEach(() => vi.restoreAllMocks());

    it('gives a mapping without a scope the top-level shareScope', async () => {
      const config = await normalizeMappings({ '@org/ui': 'libs/ui/index.ts' }, allPaths, {
        shareScope: 'x',
      });

      expect(config.sharedMappings['@org/ui']!.shareScope).toBe('x');
    });

    // A spread gets no excess-property check, and the normalized config is hashed into outNames.
    it('leaves the declared object, entries and secondaries out of the result', async () => {
      const config = await normalizeMappings({ '@org/ui': 'libs/ui/index.ts' }, io =>
        allPaths(io).patch(['@org/ui'], { secondaries: { exclude: ['@org/ui/x'] } })
      );

      expect(config).not.toHaveProperty('mappingPackages');
      expect(config.sharedMappings['@org/ui']).not.toHaveProperty('entries');
      expect(config.sharedMappings['@org/ui']).not.toHaveProperty('secondaries');
    });

    it('groups a .package() and keeps a patch on its own package', async () => {
      const config = await normalizeMappings(
        {
          '@org/lib': 'libs/lib/index.ts',
          '@org/lib/testing': 'libs/lib/testing/index.ts',
          '@org/ui': 'libs/ui/index.ts',
        },
        io => allPaths(io).patch(['@org/ui'], patch).package('@org/lib', pkg)
      );

      expect(config.sharedMappings).toEqual({
        '@org/lib': {
          ...pkg,
          entryPoints: {
            '@org/lib': file('libs/lib/index.ts'),
            '@org/lib/testing': file('libs/lib/testing/index.ts'),
          },
        },
        '@org/ui': {
          ...patch,
          entryPoints: { '@org/ui': file('libs/ui/index.ts') },
        },
      });
    });

    // One path through normalize: the builder, its get() and the object written by hand.
    describe('a builder and the object it stands for', () => {
      const ALIASES = {
        '@org/data/core': 'libs/data/core/index.ts',
        '@org/data/http': 'libs/data/http/index.ts',
        '@app/*': 'apps/*/index.ts',
        '@org/legacy': 'libs/legacy/index.ts',
      };
      const IMPORTED = {
        '@org/data/core': 'libs/data/core/index.ts',
        '@org/data/http': 'libs/data/http/index.ts',
        '@app/shell': 'apps/shell/index.ts',
        '@app/old': 'apps/old/index.ts',
      };

      it.each<
        [string, (b: TsConfigMappingsBuilder) => TsConfigMappingsBuilder, SharedMappingsConfig]
      >([
        [
          'a .package group',
          b => b.only(['@org/data']).package('@org/data', { version: '3.0.0' }),
          {
            packages: {
              '@org/data': {
                singleton: true,
                strictVersion: true,
                version: '3.0.0',
                entries: {
                  '@org/data/core': 'libs/data/core/index.ts',
                  '@org/data/http': 'libs/data/http/index.ts',
                },
              },
            },
          },
        ],
        [
          'a * key with secondaries.exclude',
          b => b.only(['@app/*']).patch(['@app/*'], { secondaries: { exclude: ['@app/old'] } }),
          {
            packages: {
              '@app/*': {
                entries: { '@app/*': 'apps/*/index.ts' },
                secondaries: { exclude: ['@app/old'] },
              },
            },
          },
        ],
        [
          'a skipped key',
          b => b.skip(['@org/legacy', '@app/*']),
          {
            packages: {
              '@org/data/core': { entries: { '@org/data/core': 'libs/data/core/index.ts' } },
              '@org/data/http': { entries: { '@org/data/http': 'libs/data/http/index.ts' } },
            },
          },
        ],
      ])('publishes the same for %s', async (_, chain, literal) => {
        const normalized = (
          mappings: (io: MemoryIo) => DeclaredFederationConfig['sharedMappings']
        ) => normalizeMappings(ALIASES, mappings, {}, IMPORTED);

        const fromBuilder = await normalized(io => chain(allPaths(io)));
        const fromGet = await normalized(io => ({
          get: context => chain(allPaths(io)).get(context),
        }));
        const fromLiteral = await normalized(() => literal);

        expect(Object.keys(fromBuilder.sharedMappings)).not.toEqual([]);
        expect(fromGet).toEqual(fromBuilder);
        expect(fromLiteral).toEqual(fromBuilder);
      });

      it('publishes the same for a base singleton: false', async () => {
        const [fromBuilder, fromLiteral] = await Promise.all([
          normalizeMappings({ '@org/ui': 'libs/ui/index.ts' }, io =>
            helpersFor(io).fromTsConfig('tsconfig.json', { singleton: false })
          ),
          normalizeMappings({ '@org/ui': 'libs/ui/index.ts' }, () => ({
            packages: {
              '@org/ui': { singleton: false, entries: { '@org/ui': 'libs/ui/index.ts' } },
            },
          })),
        ]);

        expect(fromBuilder.sharedMappings['@org/ui']).toMatchObject({ singleton: false });
        expect(fromLiteral).toEqual(fromBuilder);
      });

      it('leaves an excluded match of a * key unpublished', async () => {
        const config = await normalizeMappings(
          ALIASES,
          io =>
            allPaths(io)
              .only(['@app/*'])
              .patch(['@app/*'], { secondaries: { exclude: ['@app/old'] } }),
          {},
          IMPORTED
        );

        expect(Object.keys(config.sharedMappings)).toEqual(['@app/shell']);
      });

      // A normalized mapping package holds no `secondaries` (its outcome is its entries), so
      // changing only what a package lists leaves the packages as they were.
      it("normalizes a change to only a mapping's secondaries to the same packages", async () => {
        const [before, after] = await Promise.all([
          normalizeMappings(ALIASES, io => allPaths(io).only(['@app/*']), {}, IMPORTED),
          normalizeMappings(
            ALIASES,
            io =>
              allPaths(io)
                .only(['@app/*'])
                .patch(['@app/*'], { secondaries: { exclude: ['@app/gone'], prune: false } }),
            {},
            IMPORTED
          ),
        ]);

        expect(after.sharedMappings).toEqual(before.sharedMappings);
        for (const pkg of Object.values(after.sharedMappings)) {
          expect(pkg).not.toHaveProperty('secondaries');
        }
      });

      it('calls get() once per normalize', async () => {
        const get = vi.fn(async () => ({ packages: {} }));

        await normalizeMappings({}, () => ({ get }));

        expect(get).toHaveBeenCalledOnce();
        expect(get).toHaveBeenCalledWith({
          workspaceRoot: '/ws',
          readAliases: expect.any(Function),
        });
      });
    });

    // The object needs no tsconfig; the walk resolves its specifiers from it.
    it('builds a hand-written object with no tsconfig and no alias file', async () => {
      const io = createMemoryIo()
        .setFile(CONFIG_PATH, '')
        .setFile(path.join('/ws', 'package.json'), JSON.stringify({ version: '1.0.0' }))
        .setFile(path.join('/ws', 'libs/ui/index.ts'), '');
      // Without a tsconfig the navigator resolves no alias: the edge has no file.
      const { navigator } = scanning(io, { '@org/ui': null });
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      const config = makeConfig({
        sharedMappings: { packages: { '@org/ui': { entries: { '@org/ui': 'libs/ui' } } } },
      });

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config) },
        { ...baseOptions, cacheRoot, navigator }
      );

      expect(entryPoints(result.config)).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
    });

    // `.patch` takes the * key; the name a match publishes under would throw there.
    it('names the * key a versionless match of it is published from', async () => {
      const io = withAliases(createMemoryIo().setFile(CONFIG_PATH, ''), {
        '@org/ui/*': 'libs/ui/*/index.ts',
      })
        .setFile(path.join('/ws', 'package.json'), '{}')
        .setFile(path.join('/ws', 'libs/ui/button/index.ts'), '');
      const { navigator } = scanning(io, { '@org/ui/button': '/ws/libs/ui/button/index.ts' });
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      const config = makeConfig({
        sharedMappings: allPaths(io),
      });

      await expect(
        normalizeFederationOptionsCore(
          { io, loadConfig: loaderFor(config) },
          { ...baseOptions, cacheRoot, navigator }
        )
      ).rejects.toThrow(
        "- '@org/ui/button', read from libs/ui/button\n" +
          'Add a version to the workspace root package.json, which covers all of them, or to ' +
          "each library's, or set one with .patch(['@org/ui/*'], { version }), written after " +
          'any .package() that groups it.'
      );
    });

    // One file is one module; two specifiers on it would evaluate it twice.
    describe('two specifiers on one file', () => {
      const TWO_ON_ONE = {
        '@org/ui': 'libs/ui/src/index.ts',
        '@legacy/ui': 'libs/ui/src/index.ts',
      };
      const THROWS = "'@org/ui' and '@legacy/ui' both map to libs/ui/src/index.ts; skip one.";

      it('throw when both are published', async () => {
        await expect(
          normalizeMappings(TWO_ON_ONE, allPaths, {}, ['@org/ui', '@legacy/ui'])
        ).rejects.toThrow(THROWS);
      });

      it('build when only one is reached', async () => {
        const config = await normalizeMappings(TWO_ON_ONE, allPaths, {}, ['@legacy/ui']);

        expect(Object.keys(config.sharedMappings)).toEqual(['@legacy/ui']);
      });

      it('throw inside one package too', async () => {
        await expect(
          normalizeMappings(
            { '@org/ui': 'libs/ui/index.ts', '@org/ui/legacy': 'libs/ui/index.ts' },
            io => allPaths(io).package('@org/ui')
          )
        ).rejects.toThrow("'@org/ui' and '@org/ui/legacy' both map to libs/ui/index.ts");
      });

      it('throw for a literal key and a match of a * key', async () => {
        await expect(
          normalizeMappings(
            { '@legacy/ui': 'libs/ui/index.ts', '@org/*': 'libs/*/index.ts' },
            allPaths,
            {},
            { '@legacy/ui': 'libs/ui/index.ts', '@org/ui': 'libs/ui/index.ts' }
          )
        ).rejects.toThrow("'@legacy/ui' and '@org/ui' both map to libs/ui/index.ts; skip one.");
      });
    });
  });

  // The rule is "would it be published in remoteEntry.json?". Reachability puts a deep import
  // there, so it throws; the two tests after this cover a pruned one, which is never published,
  // and one an include publishes, which throws too.
  it('throws when a reachability-resolved mapping is not a barrel import', async () => {
    const io = withAliases(
      createMemoryIo()
        .setFile(CONFIG_PATH, '')
        .setFile(path.join('/ws', 'libs/ui/button/button.component.ts'), ''),
      { '@org/ui/*': 'libs/ui/*' }
    );
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    // A mapping has to be declared for the scan to run at all; reachability then resolves it
    // to the deep import below, which is what gets published.
    const config = makeConfig({
      sharedMappings: allPaths(io),
    });
    const { navigator } = scanning(io, {
      '@org/ui/button/button.component': path.join('/ws', 'libs/ui/button/button.component.ts'),
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config) },
        { ...baseOptions, cacheRoot, navigator }
      )
    ).rejects.toThrow(
      "- '@org/ui/button/button.component' is not a barrel: a dot in its last segment makes it " +
        'a file path.'
    );
  });

  // Pruning already removed it, so it is never published and there is nothing to complain about.
  it('does not throw for a non-barrel mapping that pruning removed', async () => {
    const io = withAliases(createMemoryIo().setFile(CONFIG_PATH, ''), {
      '@org/ui/button.component': 'libs/ui/button/button.component.ts',
    });
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    const config = makeConfig({
      sharedMappings: allPaths(io),
    });
    const { navigator } = scanning(io);

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot, navigator }
    );

    expect(entryPoints(result.config)).toEqual({});
    vi.restoreAllMocks();
  });

  // An include publishes it though nothing reaches it, so it does reach remoteEntry.json and
  // therefore does throw.
  it('throws for a non-barrel mapping an include publishes', async () => {
    const io = withAliases(createMemoryIo().setFile(CONFIG_PATH, ''), {
      '@org/ui/button.component': 'libs/ui/button/button.component.ts',
    });
    io.setFile(path.join('/ws', 'libs/ui/button/button.component.ts'), '');
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const { navigator } = scanning(io);

    const config = makeConfig({
      sharedMappings: allPaths(io).patch(['@org/ui/button.component'], {
        secondaries: { include: ['@org/ui/button.component'] },
      }),
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config) },
        { ...baseOptions, cacheRoot, navigator }
      )
    ).rejects.toThrow(/'@org\/ui\/button.component' is not a barrel/);

    vi.restoreAllMocks();
  });

  // A broken name fails in the browser, so strictImports cannot turn it into a warning.
  it('throws for a name that breaks a URL whatever strictImports says', async () => {
    const io = withAliases(createMemoryIo().setFile(CONFIG_PATH, ''), {
      '@org/a:utils': 'libs/utils/index.ts',
    }).setFile(path.join('/ws', 'libs/utils/index.ts'), '');
    importing(io, ['@org/a:utils']);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const config = makeConfig({
      sharedMappings: allPaths(io),
      features: { ...makeConfig({}).features, strictImports: false },
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config) },
        { ...baseOptions, cacheRoot }
      )
    ).rejects.toThrow("- '@org/a:utils' has a ':', which can make a URL read it as a scheme.");
  });

  // Checked here, and resolved again for every record.
  describe('mapping versions', () => {
    const normalizeUi = (io: MemoryIo) => {
      importing(io.setFile(path.join('/ws', 'libs/ui/index.ts'), ''), ['@org/ui']);
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      return normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig({ sharedMappings: allPaths(io) })) },
        { ...baseOptions, cacheRoot }
      );
    };

    it("gives each package its library's version", async () => {
      const io = withAliases(createMemoryIo().setFile(CONFIG_PATH, ''), {
        '@org/ui': 'libs/ui/index.ts',
      }).setFile(path.join('/ws', 'libs/ui/package.json'), JSON.stringify({ version: '2.1.0' }));

      const { config } = await normalizeUi(io);

      expect(versionMappingPackages(io, config.sharedMappings, '/ws')['@org/ui']?.version).toBe(
        '2.1.0'
      );
    });

    it('throws for a package with no version up to the root, naming the fix', async () => {
      const io = withAliases(createMemoryIo().setFile(CONFIG_PATH, ''), {
        '@org/ui': 'libs/ui/index.ts',
      }).setFile(path.join('/ws', 'package.json'), '{}');

      await expect(normalizeUi(io)).rejects.toThrow(
        "- '@org/ui', read from libs/ui\nAdd a version to the workspace root package.json"
      );
    });
  });

  // Nx reports workspaceRoot with the invoking shell's drive-letter case (angular-adapter#117).
  // Spelled that way, every mapping compares unequal to the files on disk, counts as unused, and
  // the build silently ships without its workspace libraries.
  // Absolute on every platform: a relative workspaceRoot is resolved against cwd first.
  const MIS_CASED = path.resolve('/drive/ws');
  const ON_DISK = path.resolve('/DRIVE/ws');

  it('resolves mappings when the supplied workspace root is mis-cased', async () => {
    const io = withAliases(
      createMemoryIo()
        .setDiskCase(MIS_CASED, ON_DISK)
        .setFile(path.join(ON_DISK, 'federation.config.js'), '')
        .setFile(path.join(ON_DISK, 'libs/ui/button/index.ts'), ''),
      { '@org/ui/*': 'libs/ui/*/index.ts' },
      ON_DISK
    );
    importing(io, ['@org/ui/button'], ON_DISK);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    const config = makeConfig({
      sharedMappings: allPaths(io).patch(['@org/ui/*'], { secondaries: { glob: true } }),
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, workspaceRoot: MIS_CASED, cacheRoot }
    );

    expect(entryPoints(result.config)).toEqual({
      '@org/ui/button': path.join(ON_DISK, 'libs/ui/button/index.ts'),
    });
    expect(result.options.workspaceRoot).toBe(ON_DISK);
  });

  // The recorded package.json seeds the linked-dep watch set and the shared-bundle content
  // signals, so it must carry the spelling the corrected workspaceRoot moved to.
  it('records a package.json in its on-disk spelling', async () => {
    const io = createMemoryIo()
      .setDiskCase(MIS_CASED, ON_DISK)
      .setFile(path.join(ON_DISK, 'federation.config.js'), '')
      .setFile(
        path.join(ON_DISK, 'package.json'),
        JSON.stringify({ dependencies: { a: '^1.0.0' } })
      )
      .setFile(path.join(ON_DISK, 'node_modules/a/package.json'), '{"version":"1.0.0"}')
      .setFile(path.join(ON_DISK, 'node_modules/a/index.js'), '');
    importing(io, ['a'], ON_DISK);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    const result = await normalizeFederationOptionsCore(
      {
        io,
        loadConfig: loaderFor(
          makeConfig({
            shared: helpersFor(io).fromPackageJson('package.json', { requiredVersion: '^1.0.0' }),
          })
        ),
      },
      { ...baseOptions, workspaceRoot: MIS_CASED, cacheRoot }
    );

    expect(result.config.shared['a']?.packageJson).toBe(
      path.join(ON_DISK, 'node_modules/a/package.json')
    );
  });

  // glob is a guess, so it drops non-barrel matches before they can be published.
  it('does not throw for non-barrel files a glob wildcard matched', async () => {
    const io = withAliases(
      createMemoryIo()
        .setFile(CONFIG_PATH, '')
        .setFile(path.join('/ws', 'libs/ui/button/index.ts'), '')
        .setFile(path.join('/ws', 'libs/ui/button/button.component.ts'), ''),
      { '@org/ui/*': 'libs/ui/*' }
    );
    importing(io, ['@org/ui/button']);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    const config = makeConfig({
      sharedMappings: allPaths(io).patch(['@org/ui/*'], { secondaries: { glob: true } }),
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot }
    );

    expect(entryPoints(result.config)).toEqual({
      '@org/ui/button': path.join('/ws', 'libs/ui/button/index.ts'),
    });
  });
});

// The adapter builds each entryPoints file with core's bareImports, so it must exist whether or
// not the walk runs.
describe('a missing entryPoints file', () => {
  it.each([
    ['nothing is shared', {}],
    ['something is shared', { shared: { packages: { rxjs: {} } } }],
  ])('throws when %s, naming entryPoints', async (_, overrides) => {
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const io = declaring(createMemoryIo().setFile(CONFIG_PATH, ''), 'rxjs');

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig(overrides)) },
        { ...baseOptions, cacheRoot, entryPoints: ['src/main.ts'] }
      )
    ).rejects.toThrow("Entry point 'src/main.ts' (adapter option `entryPoints`) does not exist");
  });
});

// withNativeFederation keeps the builder; normalize calls its get() and resolves the object.
describe('shared mappings from fromTsConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The walk starts from the exposed module, which imports what a row passes to `importing`.
  function normalizeDeclared(
    io: MemoryIo,
    config: Partial<FederationConfig> = {},
    options: Partial<NFAdapterOptions> = {}
  ) {
    if (!io.exists(ENTRY)) io.setFile(ENTRY, '');
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    return normalizeFederationOptionsCore(
      {
        io: io.setFile(CONFIG_PATH, ''),
        loadConfig: async () =>
          withNativeFederation({
            name: 'my-app',
            exposes: { './Comp': './src/comp.ts' },
            ...config,
          }),
      },
      { ...baseOptions, cacheRoot, ...options }
    );
  }

  // What the build compiles with, so it goes ahead of any root tsconfig.
  it('reads the tsConfig against the workspace root and passes it on absolute', async () => {
    const tsConfig = path.join('/ws', 'apps/shell/tsconfig.app.json');
    const io = withAliases(createMemoryIo(), { '@org/root': 'libs/root/index.ts' }).setFile(
      tsConfig,
      JSON.stringify({ compilerOptions: { paths: { '@org/app': ['src/index.ts'] } } })
    );
    importing(io.setFile(path.join('/ws', 'apps/shell/src/index.ts'), ''), ['@org/app']);

    const result = await normalizeDeclared(
      io,
      { sharedMappings: helpersFor(io).fromTsConfig('apps/shell/tsconfig.app.json') },
      { tsConfig: 'apps/shell/tsconfig.app.json' }
    );

    expect(Object.keys(result.config.sharedMappings)).toEqual(['@org/app']);
    expect(result.options.tsConfig).toBe(tsConfig);
  });

  it('passes the tsConfig on in its on-disk spelling', async () => {
    const asked = path.join('/ws', 'Apps/tsconfig.app.json');
    const disk = path.join('/ws', 'apps/tsconfig.app.json');
    const io = createMemoryIo({ caseInsensitive: true })
      .setFile(disk, '{}')
      .setDiskCase(asked, disk);

    const result = await normalizeDeclared(io, {}, { tsConfig: 'Apps/tsconfig.app.json' });

    expect(result.options.tsConfig).toBe(disk);
  });

  it('builds shared mappings from fromTsConfig, narrowed by .only', async () => {
    const io = withAliases(createMemoryIo(), {
      '@org/ui': 'libs/ui/index.ts',
      '@org/skip': 'libs/skip/index.ts',
    }).setFile(path.join('/ws', 'libs/ui/index.ts'), '');
    importing(io, ['@org/ui']);

    const { config: result } = await normalizeDeclared(io, {
      sharedMappings: allPaths(io).only(['@org/ui']),
    });

    expect(entryPoints(result)).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
  });

  // 4.x shared every alias.
  it('shares no mapping without sharedMappings, and says so once', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const io = withAliases(createMemoryIo(), { '@org/ui': 'libs/ui/index.ts' });

    const { config } = await normalizeDeclared(io);

    expect(entryPoints(config)).toEqual({});
    expect(info.mock.calls.filter(([line]) => String(line).includes('sharedMappings'))).toEqual([
      ['No mapping is shared: sharedMappings lists no packages.'],
    ]);
  });

  it('warns once for a tsconfig without paths, and shares nothing', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const io = withAliases(createMemoryIo(), {});
    const { config } = await normalizeDeclared(io, { sharedMappings: allPaths(io) });

    expect(entryPoints(config)).toEqual({});
    expect(warn).toHaveBeenCalledWith(
      "/ws/tsconfig.json has no paths, so fromTsConfig('tsconfig.json') shares no mapping."
    );
  });

  describe('without a tsconfig', () => {
    const io = () => createMemoryIo().setFile(path.join('/ws', 'package.json'), '{}');

    it('shares no mappings and does not throw', async () => {
      const { config: result } = await normalizeDeclared(io());

      expect(entryPoints(result)).toEqual({});
    });

    it('throws for fromTsConfig, naming the file', async () => {
      const memory = io();

      await expect(normalizeDeclared(memory, { sharedMappings: allPaths(memory) })).rejects.toThrow(
        `fromTsConfig('tsconfig.json') reads ${path.join('/ws', 'tsconfig.json')}, which does not ` +
          `exist; name the tsconfig relative to the workspace root (${path.resolve('/ws')}).`
      );
    });
  });
});

// INTENDED_DIFFS.D20: which alias file the build reads. cwd is stubbed so it can differ from the
// workspace root, which the characterisation harness never lets it; the memory io keeps the walk up
// to the nearest package.json off the real disk.
describe('alias lookup', () => {
  const ROOT = path.resolve('/root');

  afterEach(() => {
    stubbedCwd.path = undefined;
    vi.restoreAllMocks();
  });

  // `ws` is the workspace root, `runner` where the build is started from.
  function layout(files: Record<string, string>): MemoryIo {
    const io = createMemoryIo().setFile(path.join(ROOT, 'ws/federation.config.js'), '');
    for (const [file, content] of Object.entries(files)) io.setFile(path.join(ROOT, file), content);
    return io;
  }

  const aliases = (key: string) =>
    JSON.stringify({ compilerOptions: { paths: { [key]: [`libs/${key}/index.ts`] } } });

  // The alias keys of the navigator normalize opens; the walk opens one when anything is shared.
  async function sharedAliases(io: MemoryIo, cwd: string, tsConfig?: string) {
    stubbedCwd.path = path.join(ROOT, cwd);
    io.setFile(path.join(ROOT, 'ws', 'probe.ts'), '');
    io.setFile(path.join(ROOT, 'ws/src/main.ts'), '');
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    let opened: ModuleNavigator | undefined;
    await normalizeFederationOptionsCore(
      {
        io,
        loadConfig: async () =>
          withNativeFederation({
            name: 'app',
            exposes: { './Main': './src/main.ts' },
            sharedMappings: {
              packages: { '@probe': { version: '1.0.0', entries: { '@probe': 'probe.ts' } } },
            },
          }),
      },
      {
        ...baseOptions,
        workspaceRoot: path.join(ROOT, 'ws'),
        tsConfig,
        cacheRoot,
        navigator: async ctx => (opened = await typescriptFactories(io).navigator(ctx)),
      }
    );
    return Object.keys(opened!.aliases());
  }

  it('D20: cwd and the workspace root each hold a tsconfig', async () => {
    const io = layout({
      'ws/package.json': JSON.stringify({ version: '1.0.0' }),
      'ws/tsconfig.json': aliases('@org/ws'),
      'runner/package.json': '{}',
      'runner/tsconfig.json': aliases('@org/cwd'),
    });

    expect(await sharedAliases(io, 'runner')).toEqual(['@org/ws']);
  });

  it('D20: a relative tsConfig exists only under cwd', async () => {
    const io = layout({
      'ws/package.json': '{}',
      'ws/tsconfig.json': aliases('@org/ws'),
      'runner/tsconfig.app.json': aliases('@org/cwd'),
    });

    await expect(sharedAliases(io, 'runner', 'tsconfig.app.json')).rejects.toThrow(
      `resolves to ${path.join(ROOT, 'ws/tsconfig.app.json')}, which does not exist`
    );
  });

  it('D20: the tsConfig does not exist', async () => {
    const io = layout({ 'ws/package.json': '{}', 'ws/tsconfig.json': aliases('@org/ws') });

    await expect(sharedAliases(io, 'ws', 'tsconfig.app.json')).rejects.toThrow(
      `resolves to ${path.join(ROOT, 'ws/tsconfig.app.json')}, which does not exist`
    );
  });

  it('D20: no package.json above the workspace root or cwd', async () => {
    const io = layout({ 'ws/tsconfig.json': aliases('@org/ws') });

    expect(await sharedAliases(io, 'ws')).toEqual([]);
  });
});

// An adapter's own externals are merged into config.externals while the options are normalized.
// The adapter is passed in explicitly: federationBuilder.init passes its own.
describe('adapter externals', () => {
  const adapter = (externals: string[]) =>
    ({
      sharedCacheKey: { adapter: 'fake' },
      externals,
      setup: vi.fn(),
      build: vi.fn(),
      dispose: vi.fn(),
    }) as unknown as NFBuildAdapter;
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function normalize(config: DeclaredFederationConfig, adapterExternals: string[]) {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    return normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cacheRoot },
      adapter(adapterExternals)
    );
  }

  // getBareImports is the one list every bundle's `bareImports` and the bare import check start from.
  it('reach getBareImports, and so every bundle and the bare import check', async () => {
    const { config } = await normalize(makeConfig({ externals: ['host-sdk'] }), ['dev-client']);

    expect(config.externals).toEqual(['host-sdk', 'dev-client']);
    expect(getBareImports(config)).toContain('dev-client');
  });

  // The exposed entry imports `dev-client`, whose package imports `only-dev`; only `only-dev` is
  // shared.
  async function walkThroughDevClient(adapterExternals: string[]) {
    const installed = (name: string, index: string) =>
      io
        .setFile(
          path.join('/ws/node_modules', name, 'package.json'),
          JSON.stringify({ name, version: '1.0.0', type: 'module', exports: { '.': './index.js' } })
        )
        .setFile(path.join('/ws/node_modules', name, 'index.js'), index);
    const io = declaring(createMemoryIo().setFile(CONFIG_PATH, '').setFile(ENTRY, ''), 'only-dev');
    installed('dev-client', "import 'only-dev';");
    installed('only-dev', '');
    const edges: Record<string, string> = {
      [ENTRY]: 'dev-client',
      [path.join('/ws/node_modules/dev-client/index.js')]: 'only-dev',
    };
    const navigator = async (ctx: ProviderOptions): Promise<ModuleNavigator> => ({
      ...(await typescriptFactories(io).navigator(ctx)),
      imports: file => {
        const specifier = edges[file];
        return specifier ? [{ specifier, file: null, kind: 'value' as const }] : [];
      },
    });
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const config = makeConfig({
      shared: { packages: { 'only-dev': {} } },
    });
    return normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config), repo: createPackageJsonRepository(io) },
      { ...baseOptions, cacheRoot, navigator },
      adapter(adapterExternals)
    );
  }

  // The control for the D41 row: the same walk without the external reaches `only-dev`.
  it('leave the walk alone when none is given', async () => {
    const { config } = await walkThroughDevClient([]);

    expect(Object.keys(config.shared)).toEqual(['only-dev']);
  });

  it('D41: stop the walk', async () => {
    const { config } = await walkThroughDevClient(['dev-client']);

    expect(Object.keys(config.shared)).toEqual([]);
  });

  // Externals win: the declaration is dropped before the walk.
  it('D41: drop a shared declaration they match', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const io = installing(
      declaring(createMemoryIo().setFile(CONFIG_PATH, ''), 'dev-client', 'kept'),
      'kept'
    );
    const { navigator } = scanning(io, { 'dev-client': null, kept: null });
    const config = makeConfig({
      shared: { packages: { 'dev-client': {}, kept: {} } },
    });

    const { config: result } = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config), repo: createPackageJsonRepository(io) },
      { ...baseOptions, cacheRoot, navigator },
      adapter(['dev-client'])
    );

    expect(Object.keys(result.shared)).toEqual(['kept']);
    expect(warn).toHaveBeenCalledWith(
      "'dev-client' is declared in shared but matches the external 'dev-client'; externals win, so it is not built or published. To silence this, leave 'dev-client' out of shared, e.g. with fromPackageJson(...).skip(['dev-client'])."
    );
  });

  // An exact external under a wildcard mapping is only known once the wildcard expands on disk.
  it('D41: drop a mapping a wildcard expands into', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const io = withAliases(
      createMemoryIo()
        .setFile(CONFIG_PATH, '')
        .setFile(path.join('/ws', 'libs/ui/button/index.ts'), '')
        .setFile(path.join('/ws', 'libs/ui/card/index.ts'), ''),
      { '@org/ui/*': 'libs/ui/*/index.ts' }
    );
    const { navigator } = scanning(io);
    const config = makeConfig({
      externals: ['@org/ui/button'],
      sharedMappings: allPaths(io).patch(['@org/ui/*'], {
        secondaries: { glob: true, include: ['@org/ui/*'] },
      }),
    });

    const { config: result } = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config), repo: createPackageJsonRepository(io) },
      { ...baseOptions, cacheRoot, navigator }
    );

    expect(Object.keys(entryPoints(result))).toEqual(['@org/ui/card']);
    expect(warn).toHaveBeenCalledWith(
      "'@org/ui/button' is declared in sharedMappings but matches the external '@org/ui/button'; externals win, so it is not built or published. To silence this, leave it out of sharedMappings: skip its paths key, or exclude it in its package's secondaries."
    );
  });

  it('are not reported by the bare import check', async () => {
    const { config } = await normalize(makeConfig(), ['dev-client']);
    const io = createMemoryIo().setFile('/ws/dist/a.js', 'import "dev-client";');

    const scan = findUnresolvedImportsCore(
      io,
      '/ws/dist',
      [{ fileName: 'a.js', platform: 'browser' }],
      config,
      { $version: 'v5', name: 'host', shared: [], exposes: [] }
    );

    expect(scan.unresolved).toEqual([]);
  });

  it('leave the user list untouched and are not added twice by a second normalize', async () => {
    const userExternals = ['host-sdk'];
    const loaded = makeConfig({ externals: userExternals });

    await normalize(loaded, ['dev-client', 'host-sdk']);
    const { config } = await normalize(loaded, ['dev-client', 'host-sdk']);

    expect(userExternals).toEqual(['host-sdk']);
    expect(config.externals).toEqual(['host-sdk', 'dev-client']);
  });

  it('change nothing without an adapter', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const loaded = makeConfig({ externals: ['host-sdk'] });

    const { config } = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(loaded) },
      { ...baseOptions, cacheRoot }
    );

    expect(config).toEqual({ ...carried(loaded), shared: {}, sharedMappings: {} });
    expect(config.externals).toBe(loaded.externals);
  });

  function writeDiskConfig(externals: string[]) {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adapter-externals-'));
    tempDirs.push(workspaceRoot);
    fs.writeFileSync(
      path.join(workspaceRoot, 'federation.config.mjs'),
      `export default ${JSON.stringify(makeConfig({ externals }))};`
    );
    return {
      ...baseOptions,
      workspaceRoot,
      federationConfig: 'federation.config.mjs',
      navigator: typescriptNavigator,
      analysis: typescriptAnalysis,
    };
  }

  it('are merged and de-duplicated when passed to normalizeFederationOptions', async () => {
    const { config } = await normalizeFederationOptions(
      { ...writeDiskConfig(['host-sdk']), cacheRoot },
      adapter(['dev-client', 'host-sdk'])
    );

    expect(config.externals).toEqual(['host-sdk', 'dev-client']);
  });
});

// The checks are pinned in chunk-files.spec.ts; this row pins the wiring.
describe('chunk files', () => {
  // The prefix alone decides it, so it fails before the used-dependency scan runs.
  it('throws on a bad file prefix before the used-dependency scan', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const { navigator } = scanning(io);
    const config = makeConfig({
      shared: { packages: { rxjs: {} } },
      chunkFiles: { prefix: 'c?', relative: true },
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config) },
        { ...baseOptions, cacheRoot, navigator }
      )
    ).rejects.toThrow("chunkFiles.prefix 'c?' in the federation config is not a plain");
    expect(navigator).not.toHaveBeenCalled();
  });
});

// Type-level rows: `pnpm typecheck` enforces them, on the current TypeScript and on the floor;
// vitest only runs empty bodies. The public-api snapshot lists names, not fields or signatures.
describe('run input types', () => {
  // The config's name, the always-on cache, and adapter-only knobs core never read.
  it('has none of the removed fields', () => {
    expectTypeOf<NFAdapterOptions>().not.toHaveProperty('projectName');
    expectTypeOf<NFAdapterOptions>().not.toHaveProperty('cacheExternalArtifacts');
    expectTypeOf<NFAdapterOptions>().not.toHaveProperty('verbose');
    expectTypeOf<NFAdapterOptions>().not.toHaveProperty('watch');
    expectTypeOf<NFAdapterOptions>().not.toHaveProperty('watchLinkedDeps');
    expectTypeOf<NFAdapterOptions>().not.toHaveProperty('buildNotifications');
    expectTypeOf<NFAdapterOptions>().not.toHaveProperty('cache');
    expectTypeOf<NormalizedFederationOptions>().not.toHaveProperty('cache');
    expectTypeOf<NormalizedFederationOptions>().not.toHaveProperty('cacheRoot');
    expectTypeOf<FederationCache>().not.toHaveProperty('bundlerCache');
    expectTypeOf<NormalizedFederationConfig['features']>().not.toHaveProperty(
      'synthesizeCjsExports'
    );
  });

  it('carries the cache root', () => {
    expectTypeOf<NFAdapterOptions['cacheRoot']>().toEqualTypeOf<string | undefined>();
  });

  it('normalizes from the options and an optional adapter, with no positional cache', () => {
    expectTypeOf(normalizeFederationOptions).parameter(0).toEqualTypeOf<NFAdapterOptions>();
    expectTypeOf(normalizeFederationOptions)
      .parameter(1)
      .toEqualTypeOf<Pick<NFBuildAdapter, 'externals'> | undefined>();
    expectTypeOf(normalizeFederationOptions)
      .parameters.toHaveProperty('length')
      .toEqualTypeOf<1 | 2>();
  });
});

describe('providers', () => {
  const UI = { '@org/ui': 'libs/ui/index.ts' };

  // The exposed module imports @org/ui, so the walk publishes it.
  function normalizeWith(
    io: MemoryIo,
    config: Partial<FederationConfig> = {},
    options: Partial<NFAdapterOptions> = {}
  ) {
    importing(io.setFile(path.join('/ws', 'libs/ui/index.ts'), ''), Object.keys(UI));
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    return normalizeCore(
      {
        io: io.setFile(CONFIG_PATH, ''),
        loadConfig: async () =>
          withNativeFederation({
            name: 'my-app',
            exposes: { './Comp': './src/comp.ts' },
            ...config,
          }),
      },
      { ...baseOptions, cacheRoot, ...options }
    );
  }

  it('needs no provider without an alias file and without shared', async () => {
    const { config } = await normalizeWith(createMemoryIo());
    expect(entryPoints(config)).toEqual({});
  });

  it('needs the navigator to walk when only a mapping is shared, and names the field', async () => {
    const io = withAliases(createMemoryIo(), UI);
    const { analysis } = typescriptFactories(io);
    const sharedMappings = { packages: { '@org/ui': { entries: UI } } };
    const run = () => normalizeWith(io, { sharedMappings }, { analysis });
    await expect(run()).rejects.toThrow(
      'Walking imports to find what is published needs NFAdapterOptions.navigator, and the adapter ' +
        'passed none.'
    );
    await expect(run()).rejects.toThrow(
      'pass `navigator: typescriptNavigator` from @softarc/native-federation/typescript.'
    );
  });

  it('needs the navigator to read fromTsConfig(), and names the field', async () => {
    const io = withAliases(createMemoryIo(), UI);
    await expect(normalizeWith(io, { sharedMappings: allPaths(io) })).rejects.toThrow(
      'Reading tsconfig paths needs NFAdapterOptions.navigator, and the adapter passed none.'
    );
  });

  it('needs the navigator to prune when a package is shared', async () => {
    const shared = {
      packages: { pkg: { singleton: true, strictVersion: true, requiredVersion: '^1.0.0' } },
    };
    await expect(normalizeWith(declaring(createMemoryIo(), 'pkg'), { shared })).rejects.toThrow(
      'Walking imports to find what is published needs NFAdapterOptions.navigator'
    );
  });

  it('needs the analysis to publish a shared mapping', async () => {
    const io = withAliases(createMemoryIo(), UI);
    const { navigator } = typescriptFactories(io);
    await expect(
      normalizeWith(io, { sharedMappings: allPaths(io) }, { navigator })
    ).rejects.toThrow('Publishing a shared mapping needs NFAdapterOptions.analysis');
  });

  // Absent shares none; an array is the 4.x form.
  it('throws for sharedMappings: [], naming fromTsConfig', async () => {
    const io = withAliases(createMemoryIo(), UI);
    await expect(
      normalizeWith(io, { sharedMappings: [] as unknown as FederationConfig['sharedMappings'] })
    ).rejects.toThrow(
      "A sharedMappings array was removed in v5. Use sharedMappings: fromTsConfig('tsconfig.json', cfg)"
    );
  });

  // The alias file is not the tsconfig the build compiles with.
  it('calls the navigator per fromTsConfig() file and for the walk, without a tsConfig', async () => {
    const io = withAliases(createMemoryIo(), UI);
    const providers = typescriptFactories(io);
    const navigator = vi.fn(providers.navigator);
    await normalizeWith(io, { sharedMappings: allPaths(io) }, { ...providers, navigator });
    const aliasFile = {
      workspaceRoot: '/ws',
      aliasSource: path.join('/ws', 'tsconfig.json'),
      tsConfig: null,
    };
    expect(navigator.mock.calls).toEqual([[aliasFile], [aliasFile]]);
  });

  it('hands a passed tsConfig over as the alias file and the tsconfig the build compiles with', async () => {
    const io = withAliases(createMemoryIo(), UI);
    const providers = typescriptFactories(io);
    const navigator = vi.fn(providers.navigator);
    await normalizeWith(
      io,
      { sharedMappings: allPaths(io) },
      { ...providers, navigator, tsConfig: 'tsconfig.json' }
    );
    const tsConfig = path.join('/ws', 'tsconfig.json');
    expect(navigator).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      aliasSource: tsConfig,
      tsConfig,
    });
  });

  // The rebuilds read the navigator from the cache.
  it("leaves a navigator on the cache that follows a declaration by the config's platform", async () => {
    const lib = path.join('/ws', 'dist/lib');
    const exports = { '.': { types: './index.d.ts', node: './node.js', default: './web.js' } };
    const io = withAliases(createMemoryIo(), { ...UI, '@org/lib': 'dist/lib/index.d.ts' })
      .setFile(path.join(lib, 'package.json'), JSON.stringify({ exports }))
      .setFile(path.join(lib, 'index.d.ts'), '')
      .setFile(path.join(lib, 'node.js'), '')
      .setFile(path.join(lib, 'web.js'), '');
    const sharedMappings = { packages: { '@org/ui': { entries: UI } } };
    const scriptOn = async (platform: 'browser' | 'node') => {
      const { federationCache } = await normalizeWith(
        io,
        { platform, sharedMappings },
        typescriptFactories(io)
      );
      const navigator = federationCache.navigator!;
      return navigator.resolve('@org/lib', ENTRY, { aliases: navigator.aliases() });
    };

    expect(await scriptOn('browser')).toBe(path.join(lib, 'web.js'));
    expect(await scriptOn('node')).toBe(path.join(lib, 'node.js'));
  });

  it('keeps the factories out of the options and leaves the instances on the cache', async () => {
    const io = withAliases(createMemoryIo(), UI);
    const providers = typescriptFactories(io);
    const { options, federationCache } = await normalizeWith(
      io,
      { sharedMappings: allPaths(io) },
      providers
    );
    expect(options).not.toHaveProperty('navigator');
    expect(options).not.toHaveProperty('analysis');
    expect(federationCache.navigator?.aliases()).toEqual({
      '@org/ui': [path.join('/ws', 'libs/ui/index.ts')],
    });
    expect(federationCache.analysis).toBeDefined();
  });
});
