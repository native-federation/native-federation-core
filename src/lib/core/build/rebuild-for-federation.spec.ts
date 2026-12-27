import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type {
  ArtifactInfo,
  SharedInfo,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';

import type * as validation from '../output/validate-bare-imports.js';
import { mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';

const bundleOf = (name: string) => sharedBundleOf(name, { build: 'package' }, 'browser');

vi.mock('../output/write-federation-info.js', () => ({ writeFederationInfo: vi.fn() }));
vi.mock('../output/write-import-map.js', () => ({ writeImportMapCore: vi.fn() }));
vi.mock('./bundle-exposed-and-mappings.js', () => ({
  runExposedAndMappings: vi.fn(async () => ({ exposes: [] })),
  startExposedAndMappingRun: vi.fn(() => ({ plans: [] })),
}));
vi.mock('../output/validate-bare-imports.js', () => ({ validateBareImports: vi.fn(() => ({})) }));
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
    // Like the real one, it replaces the cached shared entry files rather than adding to them.
    fedOptions.federationCache.sharedEntryFiles = { a: { a: 'a.fresh.js' } };
    fedOptions.federationCache.sharedFiles = {
      [bundleOf('a')]: [{ fileName: 'a.fresh.js', platform: 'browser' }],
    };
  }),
}));

const { rebuildForFederation } = await import('./rebuild-for-federation.js');
const { executeSharedBundlePlans } = await import('./build-for-federation.js');
const { affectedSharedKeys } = await import('./resolve-shared-dirs.js');
const { runExposedAndMappings } = await import('./bundle-exposed-and-mappings.js');
const { validateBareImports } = await import('../output/validate-bare-imports.js');
const { collectOutputFiles } = await import('../cache/federation-cache.js');

// Like the real one, the mocked bundle step leaves its files in the cache's bundle record.
const builtOnce = (artifactInfo: ArtifactInfo, files: OutputFile[] = [], bundle = 'exposed') =>
  vi.mocked(runExposedAndMappings).mockImplementationOnce(async (_deps, _config, fedOptions) => {
    fedOptions.federationCache.builtBundles = {
      [bundle]: { inputs: [], canonicalInputs: [], files, decisions: {} },
    };
    return artifactInfo;
  });

// Like the real one, each call merges the mapping entry files it built into the cache.
const mappingsPerCall = (mappings: () => PackageFiles) =>
  vi.mocked(runExposedAndMappings).mockImplementation(async (_deps, _config, fedOptions) => {
    const cache = fedOptions.federationCache;
    cache.mappingEntryFiles = { ...cache.mappingEntryFiles, ...mappings() };
    return { exposes: [] };
  });

// Declares every shared entry point and mapping a spec's entry files name, as a build does.
function config(
  overrides: { shared?: string[]; mappings?: string[] } = {}
): NormalizedFederationConfig {
  const { shared = ['a'], mappings = [] } = overrides;
  return {
    name: 'app',
    chunks: false,
    shared: clustered(
      Object.fromEntries(shared.map(key => [key, { build: 'package', chunks: false }]))
    ),
    sharedMappings: mappingPackages(
      Object.fromEntries(mappings.map(name => [name, `/ws/libs/${name}/index.ts`]))
    ),
    platform: 'browser',
    externals: [],
    chunkFiles: { prefix: 'chunk-', relative: true },
    features: {},
  } as unknown as NormalizedFederationConfig;
}

function fedOptions(
  sharedEntryFiles: PackageFiles,
  overrides: Partial<BuildContext> = {}
): BuildContext {
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    dev: true,
    federationConfig: 'federation.config.js',
    entryPoints: [],
    federationCache: {
      sharedEntryFiles,
      sharedFiles: Object.fromEntries(
        Object.keys(sharedEntryFiles).map(name => [bundleOf(name), []])
      ),
      cachePath: '/cache',
    },
    ...overrides,
  } as BuildContext;
}

describe('rebuildForFederation — affected shared re-bundling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('re-bundles and replaces the shared entry files when a modified file hits a shared package', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set(['a']));
    const stale = { a: { a: 'a.stale.js' } };

    const info = await rebuildForFederation(
      config(),
      fedOptions(stale),
      ['a'],
      ['/dev/lib/dist/src/a.ts']
    );

    expect(executeSharedBundlePlans).toHaveBeenCalledOnce();
    expect(info.shared).toMatchObject([{ packageName: 'a', entries: { a: 'a.fresh.js' } }]);
  });

  it('reuses the cached shared entry files when no modified file hits a shared package', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    const cached = { a: { a: 'a.cached.js' } };

    const info = await rebuildForFederation(
      config(),
      fedOptions(cached),
      ['a'],
      ['/unrelated/x.ts']
    );

    expect(executeSharedBundlePlans).not.toHaveBeenCalled();
    expect(info.shared).toMatchObject([{ packageName: 'a', entries: { a: 'a.cached.js' } }]);
  });

  it('skips detection entirely when no files changed', async () => {
    const cached = { a: { a: 'a.cached.js' } };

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
    builtOnce({ exposes: [] }, browser(...fileNames));

  it('replaces the artifact files on every rebuild', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    const options = fedOptions({});

    artifactsWrite('Comp.js', 'chunk-OLD.js');
    await rebuildForFederation(config(), options, ['a'], ['/ws/src/comp.ts']);
    artifactsWrite('Comp.js', 'chunk-NEW.js');
    await rebuildForFederation(config(), options, ['a'], ['/ws/src/comp.ts']);

    expect(collectOutputFiles(options.federationCache)).toEqual(browser('Comp.js', 'chunk-NEW.js'));
  });

  it('carries the shared files over when no shared package was hit', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    const options = fedOptions({});
    options.federationCache.sharedFiles = { [bundleOf('a')]: browser('a.cached.js') };
    artifactsWrite('Comp.js');

    await rebuildForFederation(config(), options, ['a'], ['/ws/src/comp.ts']);

    expect(collectOutputFiles(options.federationCache)).toEqual(browser('a.cached.js', 'Comp.js'));
    expect(vi.mocked(validateBareImports).mock.calls[0]![3]).toEqual(
      browser('a.cached.js', 'Comp.js')
    );
    // A rebuild only repeats bare import warnings that changed.
    expect(vi.mocked(validateBareImports).mock.calls[0]![4]).toEqual({ fullReport: false });
  });

  it('refreshes the shared files when a shared package is re-bundled', async () => {
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set(['a']));
    const options = fedOptions({});
    options.federationCache.sharedFiles = {
      [bundleOf('a')]: browser('a.stale.js'),
      'gone-bundle': browser('gone.js'),
    };
    artifactsWrite('Comp.js');

    await rebuildForFederation(config(), options, ['a'], ['/dev/lib/dist/src/a.ts']);

    expect(collectOutputFiles(options.federationCache)).toEqual(browser('a.fresh.js', 'Comp.js'));
  });
});

// Issue #109: a rebuild that emitted flat entries while the remotes stayed dense let a secondary
// entry point (e.g. @angular/core/rxjs-interop) resolve to a different provider than its primary,
// loading Angular twice.
describe('rebuildForFederation — shared records', () => {
  const angular = (): PackageFiles => ({
    '@angular/core': {
      '@angular/core': 'core.js',
      '@angular/core/rxjs-interop': 'core-rxjs-interop.js',
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mappingsPerCall(() => ({}));
  });

  const angularConfig = () => config({ shared: ['@angular/core', '@angular/core/rxjs-interop'] });

  it('groups secondary entry points under their parent package', async () => {
    const info = await rebuildForFederation(
      angularConfig(),
      fedOptions(angular()),
      ['@angular/core'],
      []
    );

    expect(info.shared).toHaveLength(1);
    const [core] = info.shared as [SharedInfo];
    expect(core.packageName).toBe('@angular/core');
    expect(core.entries).toEqual({
      '@angular/core': 'core.js',
      '@angular/core/rxjs-interop': 'core-rxjs-interop.js',
    });
  });

  it('stays stable across consecutive rebuilds on the same fedOptions', async () => {
    const options = fedOptions(angular());
    const first = await rebuildForFederation(angularConfig(), options, ['@angular/core'], []);
    const second = await rebuildForFederation(angularConfig(), options, ['@angular/core'], []);

    expect(second).toEqual(first);
  });
});

describe('rebuildForFederation — build notification endpoint', () => {
  const endpoint = '/nf:build-notifications';

  // A rebuild rewrites remoteEntry.json, so it has to reach the same verdict as the
  // initial build or a watch would publish or retract the endpoint behind the app's back.
  async function rebuildWith(overrides: Partial<BuildContext>) {
    const info = await rebuildForFederation(
      config(),
      fedOptions({ a: { a: 'a.cached.js' } }, overrides),
      ['a'],
      []
    );
    return info.buildNotificationsEndpoint;
  }

  beforeEach(() => vi.clearAllMocks());

  it('publishes the endpoint on a dev rebuild', async () => {
    expect(await rebuildWith({ dev: true, buildNotificationsEndpoint: endpoint })).toBe(endpoint);
  });

  it('withholds the endpoint from a production rebuild', async () => {
    expect(await rebuildWith({ dev: false, buildNotificationsEndpoint: endpoint })).toBeUndefined();
  });

  // The adapter passes the endpoint only while its notifications are on.
  it('withholds the endpoint when the adapter passes none', async () => {
    expect(await rebuildWith({ dev: true })).toBeUndefined();
  });
});

describe('rebuildForFederation — exposed chunk closures', () => {
  let workspaceRoot: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    const actual = await vi.importActual<typeof validation>('../output/validate-bare-imports.js');
    vi.mocked(validateBareImports).mockImplementation(actual.validateBareImports);
    vi.mocked(affectedSharedKeys).mockReturnValue(new Set());
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-chunks-'));
    fs.mkdirSync(path.join(workspaceRoot, 'dist'));
  });

  afterEach(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));

  // A bundle reports which of its files are chunks; these fixtures name them `chunk-*`.
  const browserFile = (fileName: string): OutputFile =>
    fileName.startsWith('chunk-')
      ? { fileName, platform: 'browser', chunk: true }
      : { fileName, platform: 'browser' };

  const write = (files: Record<string, string>) => {
    for (const [name, code] of Object.entries(files)) {
      fs.writeFileSync(path.join(workspaceRoot, 'dist', name), code);
    }
    builtOnce(
      { exposes: [{ key: './Home', outFileName: 'home.js' }] },
      Object.keys(files).map(browserFile)
    );
  };

  // Chunks are named by content, so an edit renames them; a watch rebuild must publish the new
  // names or the runtime preloads files that no longer exist.
  it('recomputes the chunks of an exposed module from the files of each rebuild', async () => {
    const options = fedOptions({}, { workspaceRoot });

    write({ 'home.js': `import './chunk-OLD.js';`, 'chunk-OLD.js': '' });
    const first = await rebuildForFederation(config(), options, ['a'], ['/src/home.ts']);

    write({ 'home.js': `import './chunk-NEW.js';`, 'chunk-NEW.js': '' });
    const second = await rebuildForFederation(config(), options, ['a'], ['/src/home.ts']);

    expect(first.chunks).toEqual({ exposed: { exposes: { './Home': ['chunk-OLD.js'] } } });
    expect(second.chunks).toEqual({ exposed: { exposes: { './Home': ['chunk-NEW.js'] } } });
  });

  it('recomputes chunkImports from the files of each rebuild, lazy chunks included', async () => {
    const options = fedOptions({}, { workspaceRoot });
    const bare = {
      ...config(),
      chunkFiles: { prefix: 'chunk-', relative: false },
    };
    const rebuild = async (lazy: string) => {
      write({
        'home.js': `import 'chunk-A'; const r = () => import('${lazy}');`,
        'chunk-A.js': '',
        [`${lazy}.js`]: '',
      });
      return rebuildForFederation(bare, options, ['a'], ['/src/home.ts']);
    };

    await rebuild('chunk-OLD');
    const { chunkImports, chunks } = await rebuild('chunk-NEW');

    expect(chunkImports).toEqual({ 'chunk-A': 'chunk-A.js', 'chunk-NEW': 'chunk-NEW.js' });
    expect(chunks).toEqual({ exposed: { exposes: { './Home': ['chunk-A.js'] } } });
  });

  it('omits chunks and chunkImports when the remote has no chunk', async () => {
    write({ 'home.js': '' });
    const bare = { ...config(), chunkFiles: { prefix: 'chunk-', relative: false } };
    const info = await rebuildForFederation(
      bare,
      fedOptions({}, { workspaceRoot }),
      ['a'],
      ['/src/home.ts']
    );

    expect(info).not.toHaveProperty('chunks');
    expect(info).not.toHaveProperty('chunkImports');
  });

  // A shared record whose bundle the rebuild kept still gets its list, read from the files on disk;
  // a mapping record's list follows its rebuilt entry like an exposed module's.
  it('lists the chunks of shared packages and mappings on every rebuild', async () => {
    const options = fedOptions({ a: { a: 'a.js' } }, { workspaceRoot });
    options.federationCache.sharedFiles = {
      [bundleOf('a')]: [
        { fileName: 'a.js', platform: 'browser' },
        { fileName: 'chunk-A.js', platform: 'browser', chunk: true },
      ],
    };
    fs.writeFileSync(path.join(workspaceRoot, 'dist', 'a.js'), `import './chunk-A.js';`);
    fs.writeFileSync(path.join(workspaceRoot, 'dist', 'chunk-A.js'), '');
    const files = { 'lib.js': `import './chunk-L.js';`, 'chunk-L.js': '' };
    for (const [name, code] of Object.entries(files)) {
      fs.writeFileSync(path.join(workspaceRoot, 'dist', name), code);
    }
    options.federationCache.mappingEntryFiles = { lib: { lib: 'lib.js' } };
    builtOnce({ exposes: [] }, Object.keys(files).map(browserFile), mappingBundleOf('lib'));

    const preloading = config({ mappings: ['lib'] });
    preloading.shared['a']!.preload = true;
    preloading.sharedMappings['lib']!.preload = true;
    const info = await rebuildForFederation(preloading, options, ['a'], ['/src/lib.ts']);

    expect(Object.values(info.chunks!)).toEqual([
      { packages: ['a'], eager: ['chunk-A.js'] },
      { packages: ['lib'], eager: ['chunk-L.js'] },
    ]);
  });
});
