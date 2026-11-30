import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedExternalConfig } from '../../domain/config/external-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type {
  DenseSharedInfo,
  OutputFile,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';

vi.mock('../output/write-federation-info.js', () => ({ writeFederationInfo: vi.fn() }));
vi.mock('../output/write-import-map.js', () => ({ writeImportMap: vi.fn() }));
vi.mock('./bundle-exposed-and-mappings.js', () => ({
  bundleExposedAndMappings: vi.fn(async () => ({ mappings: [], exposes: [], outputFiles: [] })),
}));
vi.mock('../output/validate-bare-imports.js', () => ({ validateBareImports: vi.fn() }));
vi.mock('../output/validate-output-files.js', () => ({ validateOutputFiles: vi.fn() }));
vi.mock('../cache/cache-persistence.js', () => ({
  cacheEntryCore: vi.fn(() => ({ clear: vi.fn() })),
}));
vi.mock('./resolve-shared-dirs.js', () => ({
  resolveSharedPackageDirs: vi.fn(() => new Map()),
  affectedSharedKeys: vi.fn(),
}));
vi.mock('./build-for-federation.js', () => ({
  executeSharedBundlePlans: vi.fn(async (_plans, _config, fedOptions) => {
    // Like the real one, it replaces the cached externals rather than adding to them.
    fedOptions.federationCache.externals = [{ packageName: 'a', outFileName: 'a.fresh.js' }];
    fedOptions.federationCache.externalFiles = {
      'browser-shared': [{ fileName: 'a.fresh.js', platform: 'browser' }],
    };
  }),
}));

const { rebuildForFederation } = await import('./rebuild-for-federation.js');
const { executeSharedBundlePlans } = await import('./build-for-federation.js');
const { affectedSharedKeys } = await import('./resolve-shared-dirs.js');
const { bundleExposedAndMappings } = await import('./bundle-exposed-and-mappings.js');
const { validateBareImports } = await import('../output/validate-bare-imports.js');
const { collectOutputFiles } = await import('../cache/federation-cache.js');

// Fresh objects per call, like the real implementation, so a shareScope default written in place
// cannot survive from one rebuild into the next.
const mappingsPerCall = (mappings: () => SharedInfo[]) =>
  vi.mocked(bundleExposedAndMappings).mockImplementation(async () => ({
    mappings: mappings(),
    exposes: [],
    outputFiles: [],
  }));

function config(overrides: { shareScope?: string } = {}): NormalizedFederationConfig {
  return {
    name: 'app',
    chunks: false,
    shared: {
      a: { platform: 'browser', build: 'default', chunks: false } as NormalizedExternalConfig,
    },
    sharedMappings: {},
    sharedMappingsConfig: {},
    ...(overrides.shareScope ? { shareScope: overrides.shareScope } : {}),
    features: {},
  } as unknown as NormalizedFederationConfig;
}

function fedOptions(
  externals: SharedInfo[],
  overrides: Partial<NormalizedFederationOptions> = {}
): NormalizedFederationOptions {
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    dev: true,
    federationConfig: 'federation.config.js',
    projectName: 'app',
    entryPoints: [],
    cacheExternalArtifacts: true,
    federationCache: { externals, bundlerCache: {}, cachePath: '/cache' },
    ...overrides,
  } as NormalizedFederationOptions;
}

describe('rebuildForFederation — affected-external re-bundling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('re-bundles and replaces externals when a modified file hits a shared package', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set(['a']));
    const stale: SharedInfo[] = [{ packageName: 'a', outFileName: 'a.stale.js' } as SharedInfo];

    const info = await rebuildForFederation(
      config(),
      fedOptions(stale),
      ['a'],
      ['/dev/lib/dist/src/a.ts']
    );

    expect(executeSharedBundlePlans).toHaveBeenCalledOnce();
    expect(info.shared).toEqual([{ packageName: 'a', entries: { a: 'a.fresh.js' } }]);
  });

  it('reuses cached externals when no modified file hits a shared package', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    const cached: SharedInfo[] = [{ packageName: 'a', outFileName: 'a.cached.js' } as SharedInfo];

    const info = await rebuildForFederation(
      config(),
      fedOptions(cached),
      ['a'],
      ['/unrelated/x.ts']
    );

    expect(executeSharedBundlePlans).not.toHaveBeenCalled();
    expect(info.shared).toEqual([{ packageName: 'a', entries: { a: 'a.cached.js' } }]);
  });

  it('skips detection entirely when no files changed', async () => {
    const cached: SharedInfo[] = [{ packageName: 'a', outFileName: 'a.cached.js' } as SharedInfo];

    await rebuildForFederation(config(), fedOptions(cached), ['a'], []);

    expect(affectedSharedKeys).not.toHaveBeenCalled();
    expect(executeSharedBundlePlans).not.toHaveBeenCalled();
  });
});

describe('rebuildForFederation — output files (core#177)', () => {
  beforeEach(() => vi.clearAllMocks());

  const browser = (...fileNames: string[]): OutputFile[] =>
    fileNames.map(fileName => ({ fileName, platform: 'browser' }));
  const artifactsWrite = (...fileNames: string[]) =>
    vi.mocked(bundleExposedAndMappings).mockResolvedValueOnce({
      mappings: [],
      exposes: [],
      outputFiles: browser(...fileNames),
    });

  it('replaces the artifact files on every rebuild', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    const options = fedOptions([]);

    artifactsWrite('Comp.js', 'chunk-OLD.js');
    await rebuildForFederation(config(), options, ['a'], ['/ws/src/comp.ts']);
    artifactsWrite('Comp.js', 'chunk-NEW.js');
    await rebuildForFederation(config(), options, ['a'], ['/ws/src/comp.ts']);

    expect(collectOutputFiles(options.federationCache)).toEqual(browser('Comp.js', 'chunk-NEW.js'));
  });

  it('carries the external files over when no shared package was hit', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    const options = fedOptions([]);
    options.federationCache.externalFiles = { 'browser-shared': browser('a.cached.js') };
    artifactsWrite('Comp.js');

    await rebuildForFederation(config(), options, ['a'], ['/ws/src/comp.ts']);

    expect(collectOutputFiles(options.federationCache)).toEqual(browser('a.cached.js', 'Comp.js'));
    expect(vi.mocked(validateBareImports).mock.calls[0]![3]).toEqual(
      browser('a.cached.js', 'Comp.js')
    );
    // A rebuild only repeats bare import warnings that changed.
    expect(vi.mocked(validateBareImports).mock.calls[0]![4]).toEqual({ fullReport: false });
  });

  it('refreshes the external files when a shared package is re-bundled', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set(['a']));
    const options = fedOptions([]);
    options.federationCache.externalFiles = {
      'browser-shared': browser('a.stale.js'),
      'browser-gone': browser('gone.js'),
    };
    artifactsWrite('Comp.js');

    await rebuildForFederation(config(), options, ['a'], ['/dev/lib/dist/src/a.ts']);

    expect(collectOutputFiles(options.federationCache)).toEqual(browser('a.fresh.js', 'Comp.js'));
  });
});

// Issue #109: a rebuild that emitted flat entries while the remotes stayed dense let a secondary
// entry point (e.g. @angular/core/rxjs-interop) resolve to a different provider than its primary,
// loading Angular twice.
describe('rebuildForFederation — dense shared records', () => {
  const angular = (): SharedInfo[] =>
    [
      { packageName: '@angular/core', outFileName: 'core.js', version: '21.0.0', singleton: true },
      {
        packageName: '@angular/core/rxjs-interop',
        outFileName: 'core-rxjs-interop.js',
        version: '21.0.0',
        singleton: true,
      },
    ] as SharedInfo[];

  beforeEach(() => {
    vi.clearAllMocks();
    mappingsPerCall(() => []);
  });

  it('groups secondary entry points under their parent package', async () => {
    const info = await rebuildForFederation(config(), fedOptions(angular()), ['@angular/core'], []);

    expect(info.shared).toHaveLength(1);
    const [core] = info.shared as [DenseSharedInfo];
    expect(core.packageName).toBe('@angular/core');
    expect(core.entries).toEqual({
      '@angular/core': 'core.js',
      '@angular/core/rxjs-interop': 'core-rxjs-interop.js',
    });
  });

  it('stays stable across consecutive rebuilds on the same fedOptions', async () => {
    const options = fedOptions(angular());
    const first = await rebuildForFederation(config(), options, ['@angular/core'], []);
    const second = await rebuildForFederation(config(), options, ['@angular/core'], []);

    expect(second).toEqual(first);
  });
});

describe('rebuildForFederation — shareScope default', () => {
  beforeEach(() => vi.clearAllMocks());

  // The mock re-describes mappings per call, like the real one, so a default that only reached the
  // (long-lived) cached externals would leave this one bare.
  it('applies the configured scope to cached externals and freshly described mappings', async () => {
    mappingsPerCall(() => [{ packageName: '@my/lib', outFileName: 'my-lib.js' } as SharedInfo]);
    const cached: SharedInfo[] = [{ packageName: 'a', outFileName: 'a.cached.js' } as SharedInfo];

    const info = await rebuildForFederation(
      config({ shareScope: 'my-scope' }),
      fedOptions(cached),
      ['a'],
      []
    );

    expect(info.shared.map(s => [s.packageName, s.shareScope])).toEqual([
      ['a', 'my-scope'],
      ['@my/lib', 'my-scope'],
    ]);
  });

  it('keeps an explicit per-external scope', async () => {
    mappingsPerCall(() => []);
    const cached: SharedInfo[] = [
      { packageName: 'a', outFileName: 'a.cached.js', shareScope: 'own-scope' } as SharedInfo,
    ];

    const info = await rebuildForFederation(
      config({ shareScope: 'my-scope' }),
      fedOptions(cached),
      ['a'],
      []
    );

    expect(info.shared[0]!.shareScope).toBe('own-scope');
  });
});

describe('rebuildForFederation — build notification endpoint', () => {
  const endpoint = '/nf:build-notifications';

  // A rebuild rewrites remoteEntry.json, so it has to reach the same verdict as the
  // initial build or a watch would publish or retract the endpoint behind the app's back.
  async function rebuildWith(overrides: Partial<NormalizedFederationOptions>) {
    const cached: SharedInfo[] = [{ packageName: 'a', outFileName: 'a.cached.js' } as SharedInfo];
    const info = await rebuildForFederation(config(), fedOptions(cached, overrides), ['a'], []);
    return info.buildNotificationsEndpoint;
  }

  beforeEach(() => vi.clearAllMocks());

  it('publishes the endpoint for an enabled dev rebuild', async () => {
    expect(await rebuildWith({ dev: true, buildNotifications: { enable: true, endpoint } })).toBe(
      endpoint
    );
  });

  it('withholds the endpoint from a production rebuild', async () => {
    expect(
      await rebuildWith({ dev: false, buildNotifications: { enable: true, endpoint } })
    ).toBeUndefined();
  });

  it('withholds the endpoint when notifications are disabled', async () => {
    expect(
      await rebuildWith({ dev: true, buildNotifications: { enable: false, endpoint } })
    ).toBeUndefined();
  });

  it('withholds the endpoint when notifications are unconfigured', async () => {
    expect(await rebuildWith({ dev: true })).toBeUndefined();
  });
});

describe('rebuildForFederation — exposed chunk closures', () => {
  let workspaceRoot: string;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-chunks-'));
    fs.mkdirSync(path.join(workspaceRoot, 'dist'));
  });

  afterEach(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));

  const write = (files: Record<string, string>) => {
    for (const [name, code] of Object.entries(files)) {
      fs.writeFileSync(path.join(workspaceRoot, 'dist', name), code);
    }
    vi.mocked(bundleExposedAndMappings).mockResolvedValueOnce({
      mappings: [],
      exposes: [{ key: './Home', outFileName: 'home.js' }],
      outputFiles: Object.keys(files).map(fileName => ({ fileName, platform: 'browser' })),
    });
  };

  // Chunks are named by content, so an edit renames them; a watch rebuild must publish the new
  // names or the runtime preloads files that no longer exist.
  it('recomputes exposes[].chunks from the files of each rebuild', async () => {
    const options = fedOptions([], { workspaceRoot });

    write({ 'home.js': `import './chunk-OLD.js';`, 'chunk-OLD.js': '' });
    const first = await rebuildForFederation(config(), options, ['a'], ['/src/home.ts']);

    write({ 'home.js': `import './chunk-NEW.js';`, 'chunk-NEW.js': '' });
    const second = await rebuildForFederation(config(), options, ['a'], ['/src/home.ts']);

    expect(first.exposes[0]!.chunks).toEqual({
      '@nf-internal/chunk-OLD': { file: 'chunk-OLD.js', initial: true },
    });
    expect(second.exposes[0]!.chunks).toEqual({
      '@nf-internal/chunk-NEW': { file: 'chunk-NEW.js', initial: true },
    });
  });

  // A shared record whose bundle the rebuild kept still gets its map, read from the files on disk;
  // a mapping record's map follows its rebuilt entry like an exposed module's.
  it('lists the chunks of shared and mapping records on every rebuild', async () => {
    const options = fedOptions([{ packageName: 'a', outFileName: 'a.js' } as SharedInfo], {
      workspaceRoot,
    });
    options.federationCache.externalFiles = {
      'browser-shared': [
        { fileName: 'a.js', platform: 'browser' },
        { fileName: 'chunk-A.js', platform: 'browser' },
      ],
    };
    fs.writeFileSync(path.join(workspaceRoot, 'dist', 'a.js'), `import '@nf-internal/chunk-A';`);
    fs.writeFileSync(path.join(workspaceRoot, 'dist', 'chunk-A.js'), '');
    const files = { 'lib.js': `import './chunk-L.js';`, 'chunk-L.js': '' };
    for (const [name, code] of Object.entries(files)) {
      fs.writeFileSync(path.join(workspaceRoot, 'dist', name), code);
    }
    vi.mocked(bundleExposedAndMappings).mockResolvedValueOnce({
      mappings: [{ packageName: 'lib', outFileName: 'lib.js' } as SharedInfo],
      exposes: [],
      outputFiles: Object.keys(files).map(fileName => ({ fileName, platform: 'browser' })),
    });

    const info = await rebuildForFederation(config(), options, ['a'], ['/src/lib.ts']);

    expect(
      Object.fromEntries(info.shared.map(s => [s.packageName, (s as DenseSharedInfo).chunks]))
    ).toEqual({
      a: { '@nf-internal/chunk-A': { file: 'chunk-A.js', initial: true } },
      lib: { '@nf-internal/chunk-L': { file: 'chunk-L.js', initial: true } },
    });
  });
});
