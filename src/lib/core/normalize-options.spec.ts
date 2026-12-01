import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizeFederationOptions, normalizeFederationOptionsCore } from './normalize-options.js';
import { setBuildAdapter } from './build/build-adapter.js';
import { getExternals } from './build/get-externals.js';
import { findUnresolvedImportsCore } from './output/validate-bare-imports.js';
import type {
  NFBuildAdapter,
  NFBuildAdapterOptions,
} from '../domain/core/build-adapter.contract.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { prepareSkipList } from '../config/default-skip-list.js';
import { logger } from '../utils/logger.js';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { NormalizedExternalConfig } from '../domain/config/external-config.contract.js';
import type {
  FederationOptions,
  NFAdapterOptions,
  NormalizedFederationOptions,
} from '../domain/core/federation-options.contract.js';
import type { FederationCache } from '../domain/core/federation-cache.contract.js';
import type { SharedInfo } from '../domain/core/federation-info.contract.js';
import { addExternalsToCache } from './cache/federation-cache.js';
import {
  getConfigContext,
  usePackageJson,
  useWorkspace,
  type ConfigurationContext,
} from '../config/configuration-context.js';
import { CHUNK_PREFIX } from '../domain/core/chunk.js';

const CONFIG_PATH = path.join('/ws', 'federation.config.js');

const cache: FederationCache = {
  externals: [],
  bundlerCache: undefined,
  cachePath: '/cache',
};

const baseOptions: NFAdapterOptions = {
  workspaceRoot: '/ws',
  outputPath: 'dist',
  federationConfig: 'federation.config.js',
};

function makeConfig(
  overrides: Partial<NormalizedFederationConfig> = {}
): NormalizedFederationConfig {
  return {
    $type: 'classic',
    name: 'my-app',
    exposes: { './Comp': { file: './src/comp.ts' } },
    shared: {},
    sharedMappings: {},
    sharedMappingsConfig: {},
    skip: prepareSkipList([]),
    chunks: false,
    externals: [],
    chunkNames: { importPrefix: '@nf-internal' },
    features: {
      mappingVersion: false,
      ignoreUnusedDeps: false,
      denseChunking: true,
      denseExternals: true,
      integrityHashes: false,
      strictImports: false,
    },
    ...overrides,
  };
}

const loaderFor = (config: NormalizedFederationConfig) => async () => config;

describe('normalizeFederationOptionsCore', () => {
  // normalizeFederationOptionsCore sets the module-level config context; keep it from leaking.
  afterEach(() => {
    useWorkspace('');
    usePackageJson(undefined);
  });

  it('throws when the federation config file does not exist', async () => {
    const io = createMemoryIo();
    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache }
      )
    ).rejects.toThrow(/Expected/);
  });

  it('derives entryPoints from the loaded config', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const config = makeConfig();

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cache }
    );

    expect(result.config).toEqual(config);
    expect(result.options.entryPoints).toEqual(['./src/comp.ts']);
  });

  describe('project-scoped cachePath', () => {
    // buildForFederation used to append the name on every call, so one cache object serving two
    // builds ended up at '/cache/app/app'. Scoping here happens once per normalize instead.
    it('scopes the supplied cache path to the project', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache }
      );

      expect(result.options.federationCache.cachePath).toBe(path.join('/cache', 'my_app'));
    });

    it('derives the scoped path from the workspace when no cache is supplied', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        baseOptions
      );

      expect(result.options.federationCache.cachePath).toBe(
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
          { ...baseOptions, cache }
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
          { ...baseOptions, cache }
        )
      ).rejects.toThrow(`\`name\` in ${CONFIG_PATH} names the project's cache folder`);
    });

    // A known limit, documented rather than checked: `name` must be unique per workspace.
    // The cold miss this causes is pinned in cache-persistence.spec.ts.
    it('gives two configs with one name the same cache folder', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const host = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig({ exposes: {} })) },
        { ...baseOptions, cache }
      );
      const remote = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache }
      );

      expect(remote.options.federationCache.cachePath).toBe(host.options.federationCache.cachePath);
    });

    it('leaves the supplied cache untouched so it can be normalized again', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');
      const supplied: FederationCache = { externals: [], bundlerCache: undefined, cachePath: '/c' };

      const first = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache: supplied }
      );
      const second = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache: supplied }
      );

      expect(supplied.cachePath).toBe('/c');
      expect(second.options.federationCache.cachePath).toBe(
        first.options.federationCache.cachePath
      );
      // federationBuilder runs a full build when the cache object changes, so every init
      // with the same supplied cache must still start with one.
      expect(second.options.federationCache).not.toBe(first.options.federationCache);
    });

    it('keeps the supplied cache out of the normalized options', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache }
      );

      expect(result.options).not.toHaveProperty('cache');
    });

    // A build pushes onto externals (addExternalsToCache) but replaces it wholesale on an
    // invalidating rebuild. Sharing the array would let a re-normalize pick up the pre-reset
    // entries and emit every shared package twice.
    it('isolates externals so a build cannot write back into the supplied cache', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');
      const supplied: FederationCache = { externals: [], bundlerCache: undefined, cachePath: '/c' };

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache: supplied }
      );

      expect(result.options.federationCache.externals).not.toBe(supplied.externals);

      addExternalsToCache(result.options.federationCache, 'browser-shared', {
        externals: [{ packageName: 'a', outFileName: 'a.js' } as SharedInfo],
        outputFiles: [{ fileName: 'a.js', platform: 'browser' }],
      });

      expect(supplied.externals).toEqual([]);
      expect(supplied.externalFiles).toBeUndefined();
    });

    it('keeps the bundler cache identity so callers can still reach into it', async () => {
      const io = createMemoryIo().setFile(CONFIG_PATH, '');
      const bundlerCache = { marker: true };
      const supplied: FederationCache<typeof bundlerCache> = {
        externals: [],
        bundlerCache,
        cachePath: '/c',
      };

      const result = await normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(makeConfig()) },
        { ...baseOptions, cache: supplied }
      );

      expect(result.options.federationCache.bundlerCache).toBe(bundlerCache);
    });
  });

  it('loads the config through the injected ConfigLoader (no disk import)', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const loadConfig = vi.fn(async () => makeConfig({ name: 'custom' }));

    await normalizeFederationOptionsCore({ io, loadConfig }, { ...baseOptions, cache });

    expect(loadConfig).toHaveBeenCalledWith(CONFIG_PATH);
  });

  // Adapters that call normalizeFederationOptions directly (the esbuild adapter) never went
  // through federationBuilder.init, so shareAll() in the config resolved package.json from cwd.
  it('sets the workspace context before the config is loaded', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    let seen: ConfigurationContext | undefined;
    const loadConfig = vi.fn(async () => {
      seen = { ...getConfigContext() };
      return makeConfig();
    });

    await normalizeFederationOptionsCore(
      { io, loadConfig },
      { ...baseOptions, packageJson: '/ws/package.json', cache }
    );

    expect(seen).toEqual({ workspaceRoot: '/ws', packageJson: '/ws/package.json' });
  });

  // A relative root would otherwise travel on until sheriff throws "FsPath: … is not absolute".
  it('resolves a relative workspace root against cwd once', async () => {
    const root = path.resolve('ws');
    const io = createMemoryIo().setFile(path.join(root, 'federation.config.js'), '');
    let seen: ConfigurationContext | undefined;
    const loadConfig = vi.fn(async () => {
      seen = { ...getConfigContext() };
      return makeConfig();
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig },
      { ...baseOptions, workspaceRoot: 'ws', cache }
    );

    expect(loadConfig).toHaveBeenCalledWith(path.join(root, 'federation.config.js'));
    expect(seen?.workspaceRoot).toBe(root);
    expect(result.options.workspaceRoot).toBe(root);
  });

  // core#251: a relative packageJson read against cwd would seed the shared-dep lookups elsewhere.
  it('resolves a relative packageJson against the workspace root', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    let seen: ConfigurationContext | undefined;
    const loadConfig = vi.fn(async () => {
      seen = { ...getConfigContext() };
      return makeConfig();
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig },
      { ...baseOptions, packageJson: 'apps/shell/package.json', cache }
    );

    const expected = path.join(path.resolve('/ws'), 'apps/shell/package.json');
    expect(seen?.packageJson).toBe(expected);
    expect(result.options.packageJson).toBe(expected);
  });

  it('keeps an absolute packageJson outside the workspace root', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const outside = path.resolve('/other/package.json');

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: vi.fn(async () => makeConfig()) },
      { ...baseOptions, packageJson: outside, cache }
    );

    expect(result.options.packageJson).toBe(outside);
  });

  // Several remotes built in one process: each config must see its own workspace root.
  it('gives concurrent calls their own workspace context', async () => {
    const configA = path.join('/a', 'federation.config.js');
    const configB = path.join('/b', 'federation.config.js');
    const io = createMemoryIo().setFile(configA, '').setFile(configB, '');
    const seen: Record<string, string | undefined> = {};
    const loadConfig = vi.fn(async (fullConfigPath: string) => {
      await new Promise(resolve => setTimeout(resolve, 0));
      seen[fullConfigPath] = getConfigContext().workspaceRoot;
      return makeConfig();
    });

    await Promise.all([
      normalizeFederationOptionsCore({ io, loadConfig }, { ...baseOptions, workspaceRoot: '/a' }),
      normalizeFederationOptionsCore({ io, loadConfig }, { ...baseOptions, workspaceRoot: '/b' }),
    ]);

    expect(seen).toEqual({ [configA]: '/a', [configB]: '/b' });
  });

  it('prunes unused shared deps via the injected factory when ignoreUnusedDeps is on', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const config = makeConfig({
      // Only the keys matter to the prune.
      shared: { keep: {} as NormalizedExternalConfig, drop: {} as NormalizedExternalConfig },
      features: { ...makeConfig().features, ignoreUnusedDeps: true },
    });
    // Fake factory: only "keep" is reported used, plus a resolved mapping.
    const usedDependenciesFactory = vi.fn(() => () => ({
      external: new Set(['keep']),
      internal: { '/ws/libs/ui/x.ts': '@org/ui/x' },
    }));

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config), usedDependenciesFactory },
      { ...baseOptions, cache }
    );

    expect(usedDependenciesFactory).toHaveBeenCalledWith('/ws', undefined);
    expect(Object.keys(result.config.shared)).toEqual(['keep']);
    expect(result.config.sharedMappings).toEqual({ '/ws/libs/ui/x.ts': '@org/ui/x' });
    expect(info).toHaveBeenCalled();
    info.mockRestore();
  });

  it('skips the used dependency scan when nothing is shared', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const usedDependenciesFactory = vi.fn(() => () => ({
      external: new Set<string>(),
      internal: {},
    }));
    const config = makeConfig({
      shared: {},
      sharedMappings: {},
      features: { ...makeConfig().features, ignoreUnusedDeps: true },
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config), usedDependenciesFactory },
      { ...baseOptions, cache }
    );

    expect(usedDependenciesFactory).not.toHaveBeenCalled();
    expect(result.config.shared).toEqual({});
    expect(result.config.sharedMappings).toEqual({});
  });

  it('still runs the scan when only shared mappings are configured', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const usedDependenciesFactory = vi.fn(() => () => ({
      external: new Set<string>(),
      internal: { '/ws/libs/ui/x.ts': '@org/ui/x' },
    }));
    const config = makeConfig({
      shared: {},
      sharedMappings: { '/ws/libs/ui': '@org/ui' },
      features: { ...makeConfig().features, ignoreUnusedDeps: true },
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config), usedDependenciesFactory },
      { ...baseOptions, cache }
    );

    expect(usedDependenciesFactory).toHaveBeenCalled();
    expect(result.config.sharedMappings).toEqual({ '/ws/libs/ui/x.ts': '@org/ui/x' });
    vi.restoreAllMocks();
  });

  it('drops wildcard shared mappings and warns when ignoreUnusedDeps is off', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const config = makeConfig({ sharedMappings: { './a/*': 'lib/a/*', './b': 'lib/b' } });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cache }
    );

    expect(result.config.sharedMappings).toEqual({ './b': 'lib/b' });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  // resolveGlob materialises the pattern, so there is nothing left to warn about.
  it('expands rather than drops a resolveGlob wildcard when ignoreUnusedDeps is off', async () => {
    const io = createMemoryIo()
      .setFile(CONFIG_PATH, '')
      .setFile(path.join('/ws', 'libs/ui/button/index.ts'), '');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const config = makeConfig({
      sharedMappings: { [path.join('/ws', 'libs/ui/*/index.ts')]: '@org/ui/*' },
      sharedMappingsConfig: {
        '@org/ui/*': {
          singleton: true,
          strictVersion: true,
          resolveGlob: true,
        },
      },
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cache }
    );

    expect(result.config.sharedMappings).toEqual({
      [path.join('/ws', 'libs/ui/button/index.ts')]: '@org/ui/button',
    });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // The rule is "would it be published in remoteEntry.json?". Reachability puts a deep import
  // there, so it throws; the two tests after this cover the paths that never publish one.
  it('throws when a reachability-resolved mapping is not a barrel import', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    // A mapping has to be declared for the scan to run at all; reachability then resolves it
    // to the deep import below, which is what gets published.
    const config = makeConfig({
      sharedMappings: { [path.join('/ws', 'libs/ui/*')]: '@org/ui/*' },
      features: { ...makeConfig({}).features, ignoreUnusedDeps: true },
    });
    const usedDependenciesFactory = () => () => ({
      external: new Set<string>(),
      internal: {
        '/ws/libs/ui/button/button.component.ts': '@org/ui/button/button.component',
      },
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config), usedDependenciesFactory },
        { ...baseOptions, cache }
      )
    ).rejects.toThrow(/Only barrel imports can be shared/);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Only barrel imports can be shared'));
  });

  // Pruning already removed it, so it is never published and there is nothing to complain about.
  it('does not throw for a non-barrel mapping that pruning removed', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    const config = makeConfig({
      sharedMappings: { '/ws/libs/ui/button/button.component.ts': '@org/ui/button.component' },
      features: { ...makeConfig({}).features, ignoreUnusedDeps: true },
    });
    const usedDependenciesFactory = () => () => ({
      external: new Set<string>(),
      internal: {},
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config), usedDependenciesFactory },
      { ...baseOptions, cache }
    );

    expect(result.config.sharedMappings).toEqual({});
    vi.restoreAllMocks();
  });

  // With pruning off nothing is dropped, so the same mapping does reach remoteEntry.json and
  // therefore does throw. Turning pruning off is opting into publishing what you mapped.
  it('throws for a non-barrel mapping when ignoreUnusedDeps is off', async () => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const config = makeConfig({
      sharedMappings: { '/ws/libs/ui/button/button.component.ts': '@org/ui/button.component' },
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config) },
        { ...baseOptions, cache }
      )
    ).rejects.toThrow(/Only barrel imports can be shared/);

    vi.restoreAllMocks();
  });

  // angular-adapter#117: Nx reports workspaceRoot with the invoking shell's drive-letter
  // case, while the sharedMappings keys descend from cwd(). Every mapping then compares
  // unequal, gets classified unused, and the build silently ships without its workspace
  // libraries. This is the funnel the Angular adapter goes through -- it never calls
  // federationBuilder.init, so useWorkspace alone would not cover it.
  // Absolute on every platform: a relative workspaceRoot is resolved against cwd first.
  const MIS_CASED = path.resolve('/drive/ws');
  const ON_DISK = path.resolve('/DRIVE/ws');

  it('resolves mappings when the supplied workspace root is mis-cased', async () => {
    const io = createMemoryIo()
      .setDiskCase(MIS_CASED, ON_DISK)
      .setFile(path.join(ON_DISK, 'federation.config.js'), '')
      .setFile(path.join(ON_DISK, 'libs/ui/button/index.ts'), '');

    const config = makeConfig({
      sharedMappings: { [path.join(ON_DISK, 'libs/ui/*/index.ts')]: '@org/ui/*' },
      sharedMappingsConfig: {
        '@org/ui/*': { singleton: true, strictVersion: true, resolveGlob: true },
      },
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, workspaceRoot: MIS_CASED, cache }
    );

    expect(result.config.sharedMappings).toEqual({
      [path.join(ON_DISK, 'libs/ui/button/index.ts')]: '@org/ui/button',
    });
    expect(result.options.workspaceRoot).toBe(ON_DISK);
  });

  // packageJson seeds folderOf() in resolve-shared-dirs and bundle-shared, so leaving it
  // mis-cased would keep the linked-dep watch set and the shared-bundle content signals on
  // the spelling the corrected workspaceRoot just moved away from.
  it('resolves the supplied packageJson to its on-disk spelling', async () => {
    const io = createMemoryIo()
      .setDiskCase(MIS_CASED, ON_DISK)
      .setDiskCase(path.join(MIS_CASED, 'package.json'), path.join(ON_DISK, 'package.json'))
      .setFile(path.join(ON_DISK, 'federation.config.js'), '');

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(makeConfig()) },
      {
        ...baseOptions,
        workspaceRoot: MIS_CASED,
        packageJson: path.join(MIS_CASED, 'package.json'),
        cache,
      }
    );

    expect(result.options.packageJson).toBe(path.join(ON_DISK, 'package.json'));
  });

  // resolveGlob is a guess, so it drops non-barrel matches before they can be published.
  it('does not throw for non-barrel files a resolveGlob wildcard matched', async () => {
    const io = createMemoryIo()
      .setFile(CONFIG_PATH, '')
      .setFile(path.join('/ws', 'libs/ui/button/index.ts'), '')
      .setFile(path.join('/ws', 'libs/ui/button/button.component.ts'), '');

    const config = makeConfig({
      sharedMappings: { [path.join('/ws', 'libs/ui/*')]: '@org/ui/*' },
      sharedMappingsConfig: {
        '@org/ui/*': { singleton: true, strictVersion: true, resolveGlob: true },
      },
    });

    const result = await normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cache }
    );

    expect(result.config.sharedMappings).toEqual({
      [path.join('/ws', 'libs/ui/button/index.ts')]: '@org/ui/button',
    });
  });
});

// An adapter's own externals are merged into config.externals while the options are normalized.
// The adapter is passed in explicitly: federationBuilder.init passes its own, and a builder that
// normalizes itself passes its adapter as the second argument.
describe('adapter externals', () => {
  const adapter = (externals: string[]) =>
    ({ externals, setup: vi.fn(), build: vi.fn(), dispose: vi.fn() }) as unknown as NFBuildAdapter;
  const tempDirs: string[] = [];

  afterEach(() => {
    useWorkspace('');
    usePackageJson(undefined);
    vi.restoreAllMocks();
    setBuildAdapter(null as unknown as NFBuildAdapter);
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function normalize(config: NormalizedFederationConfig, adapterExternals: string[]) {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    return normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cache },
      adapter(adapterExternals)
    );
  }

  // getExternals is the one list every bundle's `external` and the bare import check start from.
  it('reach getExternals, and so every bundle and the bare import check', async () => {
    const { config } = await normalize(makeConfig({ externals: ['host-sdk'] }), ['dev-client']);

    expect(config.externals).toEqual(['host-sdk', 'dev-client']);
    expect(getExternals(config)).toContain('dev-client');
  });

  it('are not reported by the bare import check', async () => {
    const { config } = await normalize(makeConfig(), ['dev-client']);
    const io = createMemoryIo().setFile('/ws/dist/a.js', 'import "dev-client";');

    const scan = findUnresolvedImportsCore(
      io,
      '/ws/dist',
      [{ fileName: 'a.js', platform: 'browser' }],
      config,
      { name: 'host', shared: [], exposes: [] },
      CHUNK_PREFIX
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
      { ...baseOptions, cache }
    );

    expect(config).toEqual(loaded);
    expect(config.externals).toBe(loaded.externals);
  });

  function writeDiskConfig(externals: string[]) {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adapter-externals-'));
    tempDirs.push(workspaceRoot);
    const disk = {
      ...makeConfig({ externals }),
      skip: { strings: [], functions: [], regexps: [] },
    };
    fs.writeFileSync(
      path.join(workspaceRoot, 'federation.config.mjs'),
      `const c = ${JSON.stringify(disk)}; c.skip.strings = new Set(); export default c;`
    );
    return { ...baseOptions, workspaceRoot, federationConfig: 'federation.config.mjs' };
  }

  // The registry is process-global: a config normalized outside a build, after some adapter was
  // registered, must not silently pick up that adapter's externals.
  it('are not read from the registered adapter', async () => {
    setBuildAdapter(adapter(['dev-client']));

    const { config } = await normalizeFederationOptions({
      ...writeDiskConfig(['host-sdk']),
      cache,
    });

    expect(config.externals).toEqual(['host-sdk']);
  });

  it('are merged and de-duplicated when passed to normalizeFederationOptions', async () => {
    const { config } = await normalizeFederationOptions(
      { ...writeDiskConfig(['host-sdk']), cache },
      adapter(['dev-client', 'host-sdk'])
    );

    expect(config.externals).toEqual(['host-sdk', 'dev-client']);
  });
});

// The prefix and its checks are pinned in chunk-names.spec.ts; these rows pin the wiring.
describe('chunk import prefix', () => {
  const adapter = (externals: string[]) =>
    ({ externals, setup: vi.fn(), build: vi.fn(), dispose: vi.fn() }) as unknown as NFBuildAdapter;

  async function normalize(config: NormalizedFederationConfig, adapterExternals: string[] = []) {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    return normalizeFederationOptionsCore(
      { io, loadConfig: loaderFor(config) },
      { ...baseOptions, cache },
      adapter(adapterExternals)
    );
  }

  // A config from another core copy's withNativeFederation has no chunkNames; without this check
  // the first read of it is a TypeError.
  it('throws on a config without chunkNames, naming the file and withNativeFederation', async () => {
    const { chunkNames: _, ...older } = makeConfig();

    await expect(normalize(older as NormalizedFederationConfig)).rejects.toThrow(
      `${CONFIG_PATH} has no chunkNames, so this core's withNativeFederation did not build it`
    );
  });

  // The prefix alone decides these, so they fail before the used-dependency scan runs.
  it.each([
    ['./x', 'is not a bare name of one segment'],
    ['fs', 'is the name of a Node built-in'],
  ])('throws on the prefix %j before the used-dependency scan', async (importPrefix, message) => {
    const io = createMemoryIo().setFile(CONFIG_PATH, '');
    const usedDependenciesFactory = vi.fn(() => () => ({
      external: new Set<string>(),
      internal: {},
    }));
    const config = makeConfig({
      shared: { rxjs: {} as NormalizedExternalConfig },
      chunkNames: { importPrefix },
      features: { ...makeConfig().features, ignoreUnusedDeps: true },
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config), usedDependenciesFactory },
        { ...baseOptions, cache }
      )
    ).rejects.toThrow(message);
    expect(usedDependenciesFactory).not.toHaveBeenCalled();
  });

  // `@*` names nothing under the prefix until it is expanded, so the collision check runs after.
  it('throws when a broad wildcard mapping expands to a name under the prefix', async () => {
    const io = createMemoryIo()
      .setFile(CONFIG_PATH, '')
      .setFile(path.join('/ws', 'libs/x/index.ts'), '');
    // `@x` is no npm package name, which only warns.
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const config = makeConfig({
      chunkNames: { importPrefix: '@x' },
      sharedMappings: { [path.join('/ws', 'libs/*/index.ts')]: '@*' },
      sharedMappingsConfig: {
        '@*': { singleton: true, strictVersion: true, resolveGlob: true },
      },
    });

    await expect(
      normalizeFederationOptionsCore(
        { io, loadConfig: loaderFor(config) },
        { ...baseOptions, cache }
      )
    ).rejects.toThrow("collides with '@x' (shared, mapped or external in the federation config)");
    warn.mockRestore();
  });

  it('throws when a name in the config sits under the prefix, naming the config', async () => {
    await expect(
      normalize(
        makeConfig({
          chunkNames: { importPrefix: '@acme-chunks' },
          externals: ['@acme-chunks/*'],
        })
      )
    ).rejects.toThrow(
      "collides with '@acme-chunks/*' (shared, mapped or external in the federation config)"
    );
  });

  // The adapter's externals are checked apart from the config's, so the error names their source.
  it('throws when an external the adapter adds sits under it, naming the adapter', async () => {
    await expect(
      normalize(makeConfig({ chunkNames: { importPrefix: '@acme-chunks' } }), ['@acme-chunks/dev'])
    ).rejects.toThrow("collides with '@acme-chunks/dev' (an external the build adapter adds)");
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
    expectTypeOf<NFBuildAdapterOptions>().not.toHaveProperty('watch');
    expectTypeOf<NormalizedFederationOptions>().not.toHaveProperty('cache');
    expectTypeOf<NormalizedFederationConfig['features']>().not.toHaveProperty(
      'synthesizeCjsExports'
    );
  });

  it('carries the cache and keeps FederationOptions as an alias', () => {
    expectTypeOf<NFAdapterOptions['cache']>().toEqualTypeOf<FederationCache | undefined>();
    expectTypeOf<FederationOptions>().toEqualTypeOf<NFAdapterOptions>();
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
