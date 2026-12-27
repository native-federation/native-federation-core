import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type {
  ArtifactInfo,
  SharedInfo,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { logger } from '../../utils/logger.js';
import type * as validation from '../output/validate-bare-imports.js';
import type * as outputValidation from '../output/validate-output-files.js';
import { createFakeBuildAdapter } from './__test-helpers__/fake-build-adapter.js';
import type { SharedBundleResult } from './bundle-shared.js';

import { sharedBundleOf } from '../../utils/normalize.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';

// Isolate the assembly logic in buildForFederation: no real FS writes, no build adapter.
vi.mock('../output/write-federation-info.js', () => ({ writeFederationInfo: vi.fn() }));
vi.mock('../output/write-import-map.js', () => ({ writeImportMapCore: vi.fn() }));
vi.mock('./bundle-exposed-and-mappings.js', () => ({
  bundleExposedAndMappings: vi.fn(async () => ({ exposes: [] })),
}));

vi.mock('../output/validate-bare-imports.js', () => ({ validateBareImports: vi.fn(() => ({})) }));
vi.mock('../output/validate-output-files.js', () => ({ validateOutputFiles: vi.fn() }));

// A full build replaces the cached shared entry files with what its plans bundled, so each test seeds
// `bundled` (one plan per entry) instead of the cache.
let bundled: Record<string, SharedBundleResult | (() => Promise<SharedBundleResult>)> = {};
vi.mock('./shared-bundle-plan.js', () => ({
  planSharedBundles: vi.fn(() =>
    Object.keys(bundled).map(bundleName => ({
      bundleName,
      packages: {},
      bareImports: [],
      platform: 'browser',
      chunks: false,
    }))
  ),
}));
vi.mock('./bundle-shared.js', () => ({
  bundleShared: vi.fn(async ({ bundleName }) => {
    const result = bundled[bundleName]!;
    return typeof result === 'function' ? result() : result;
  }),
}));

vi.mock('../cache/cache-persistence.js', async importActual => ({
  ...(await importActual<object>()),
  prepareCache: vi.fn(),
}));

const { buildForFederation } = await import('./build-for-federation.js');
const { writeImportMapCore } = await import('../output/write-import-map.js');
const { validateBareImports } = await import('../output/validate-bare-imports.js');
const { validateOutputFiles } = await import('../output/validate-output-files.js');
const { collectOutputFiles } = await import('../cache/federation-cache.js');
const { writeFederationInfo } = await import('../output/write-federation-info.js');
const { bundleExposedAndMappings } = await import('./bundle-exposed-and-mappings.js');

// Like the real one, the mocked bundle step leaves its files in the cache's bundle record.
const builtOnce = (artifactInfo: ArtifactInfo, files: OutputFile[] = []) =>
  vi.mocked(bundleExposedAndMappings).mockImplementationOnce(async (_config, fedOptions) => {
    fedOptions.federationCache.builtBundles = {
      exposed: { inputs: [], canonicalInputs: [], files, decisions: {} },
    };
    return artifactInfo;
  });

// Declares the packages seededShared() builds, so remoteEntry.json assembly makes their records.
function makeConfig(): NormalizedFederationConfig {
  return {
    name: 'app',
    exposes: {},
    shared: clustered({
      '@angular/common': {},
      '@angular/common/http': {},
      tslib: {},
      rxjs: {},
      react: {},
    }),
    sharedMappings: {},
    externals: [],
    platform: 'browser',
    chunkFiles: { prefix: 'chunk-', relative: true },
    features: {
      integrityHashes: false,
      strictImports: false,
    },
  };
}

const bundleOf = (name: string) => sharedBundleOf(name, { build: 'package' }, 'browser');

function makeFedOptions(
  entries: PackageFiles,
  overrides: Partial<BuildContext> = {}
): BuildContext {
  bundled = Object.fromEntries(
    Object.entries(entries).map(([name, files]) => [
      bundleOf(name),
      { entries: { [name]: files }, outputFiles: [] },
    ])
  );
  return {
    workspaceRoot: '/ws',
    outputPath: 'dist',
    federationConfig: 'federation.config.js',
    entryPoints: [],
    federationCache: { cachePath: '/cache' },
    adapter: createFakeBuildAdapter(),
    ...overrides,
  };
}

const seededShared = (): PackageFiles => ({
  '@angular/common': {
    '@angular/common': 'common.js',
    '@angular/common/http': 'common-http.js',
  },
  tslib: { tslib: 'tslib.js' },
});

describe('buildForFederation — shared records', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('makes one record per package', async () => {
    const info = await buildForFederation(makeConfig(), makeFedOptions(seededShared()), []);

    // @angular/common + secondary collapse into one record; tslib into another.
    expect(info.shared).toHaveLength(2);
    const [angular, tslib] = info.shared as [SharedInfo, SharedInfo];
    expect(angular.packageName).toBe('@angular/common');
    expect(angular.entries).toEqual({
      '@angular/common': 'common.js',
      '@angular/common/http': 'common-http.js',
    });
    expect(tslib.entries).toEqual({ tslib: 'tslib.js' });
    expect(info.shared.every(s => 'entries' in s && !('outFileName' in s))).toBe(true);
  });

  it('writes no chunks on a build that splits nothing', async () => {
    const info = await buildForFederation(makeConfig(), makeFedOptions(seededShared()), []);

    for (const owner of [...info.exposes, ...info.shared])
      expect(owner).not.toHaveProperty('chunks');
    expect(info).not.toHaveProperty('chunks');
  });

  it("names each builder's .skip() in the build-start notice", async () => {
    const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
    await buildForFederation(makeConfig(), makeFedOptions(seededShared()), []);

    expect(notice).toHaveBeenCalledWith(expect.stringContaining("each builder's .skip([...])"));
    notice.mockRestore();
  });

  it('feeds the import map the published entries', async () => {
    const info = await buildForFederation(makeConfig(), makeFedOptions(seededShared()), []);
    const imports = vi.mocked(writeImportMapCore).mock.calls[0]![1];

    expect(imports).toEqual(
      Object.fromEntries(info.shared.flatMap(s => Object.entries(s.entries)))
    );
  });
});

describe('buildForFederation — build notification endpoint', () => {
  const endpoint = '/nf:build-notifications';

  // Remotes advertise the endpoint through remoteEntry.json, so this gate is what
  // decides whether a consuming browser opens an event stream at all.
  async function buildWith(overrides: Partial<BuildContext>) {
    const info = await buildForFederation(
      makeConfig(),
      makeFedOptions(seededShared(), overrides),
      []
    );
    return info.buildNotificationsEndpoint;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('publishes the endpoint on a dev build', async () => {
    expect(await buildWith({ dev: true, buildNotificationsEndpoint: endpoint })).toBe(endpoint);
  });

  it('withholds the endpoint from a production build', async () => {
    expect(await buildWith({ dev: false, buildNotificationsEndpoint: endpoint })).toBeUndefined();
  });

  // The adapter passes the endpoint only while its notifications are on.
  it('withholds the endpoint when the adapter passes none', async () => {
    expect(await buildWith({ dev: true })).toBeUndefined();
  });
});

describe('buildForFederation — output files (core#177)', () => {
  beforeEach(() => vi.clearAllMocks());
  let workspaceRoot: string | undefined;
  afterEach(() => {
    vi.restoreAllMocks();
    if (workspaceRoot) fs.rmSync(workspaceRoot, { recursive: true, force: true });
    workspaceRoot = undefined;
  });

  it('hands validateBareImports every written file and records the same list', async () => {
    const sharedFiles: OutputFile[] = [
      { fileName: 'tslib.js', platform: 'browser' },
      { fileName: 'node-lib.js', platform: 'node' },
    ];
    const artifacts: OutputFile[] = [
      { fileName: 'Comp.js', platform: 'browser' },
      { fileName: 'chunk-X.js', platform: 'browser' },
    ];
    builtOnce({ exposes: [] }, artifacts);
    const config = makeConfig();
    const fedOptions = makeFedOptions({});
    bundled = {
      'vendor-bundle': { entries: {}, outputFiles: [sharedFiles[0]!] },
      'lib-bundle': { entries: {}, outputFiles: [sharedFiles[1]!] },
    };

    const info = await buildForFederation(config, fedOptions, []);

    expect(validateBareImports).toHaveBeenCalledWith(
      config,
      fedOptions,
      info,
      [...sharedFiles, ...artifacts],
      { fullReport: true }
    );
    expect(collectOutputFiles(fedOptions.federationCache)).toEqual([...sharedFiles, ...artifacts]);
  });

  // The validator runs unmocked here: a strict failure has to escape the build before
  // remoteEntry.json is written, or the host would load a remote that cannot resolve.
  it('fails with strictImports before remoteEntry.json is written', async () => {
    const actual = await vi.importActual<typeof validation>('../output/validate-bare-imports.js');
    vi.mocked(validateBareImports).mockImplementationOnce(actual.validateBareImports);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-strict-'));
    fs.mkdirSync(path.join(workspaceRoot, 'dist'));
    fs.writeFileSync(path.join(workspaceRoot, 'dist', 'Comp.js'), `import "@angular/common/http";`);
    builtOnce({ exposes: [] }, [{ fileName: 'Comp.js', platform: 'browser' }]);
    const config = makeConfig();
    config.features.strictImports = true;

    await expect(
      buildForFederation(config, makeFedOptions({}, { workspaceRoot }), [])
    ).rejects.toThrow(/features\.strictImports/);
    expect(writeFederationInfo).not.toHaveBeenCalled();
  });

  // An exposed build that empties the output folder wipes the shared files already in it,
  // which no per-bundle check can see. remoteEntry.json must not be written pointing at them.
  it('fails before remoteEntry.json is written when a published file is gone', async () => {
    const actual = await vi.importActual<typeof outputValidation>(
      '../output/validate-output-files.js'
    );
    vi.mocked(validateOutputFiles).mockImplementationOnce(actual.validateOutputFiles);
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-wiped-'));
    fs.mkdirSync(path.join(workspaceRoot, 'dist'));
    fs.writeFileSync(path.join(workspaceRoot, 'dist', 'Comp.js'), 'export {};');
    builtOnce({ exposes: [{ key: './Comp', outFileName: 'Comp.js' }] }, [
      { fileName: 'Comp.js', platform: 'browser' },
    ]);
    const fedOptions = makeFedOptions({}, { workspaceRoot });
    bundled = {
      [bundleOf('rxjs')]: {
        entries: { rxjs: { rxjs: 'rxjs.js' } },
        outputFiles: [{ fileName: 'rxjs.js', platform: 'browser' }],
      },
    };

    await expect(buildForFederation(makeConfig(), fedOptions, [])).rejects.toThrow(
      "NFBuildAdapter.build reported 'rxjs.js', missing from"
    );
    expect(writeFederationInfo).not.toHaveBeenCalled();
  });
});

describe('buildForFederation — an aborted build', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps the shared entry files of the last complete build', async () => {
    const fedOptions = makeFedOptions({ react: { react: 'react.js' } });
    await buildForFederation(makeConfig(), fedOptions, []);

    bundled = {
      [bundleOf('vue')]: { entries: { vue: { vue: 'vue.js' } }, outputFiles: [] },
      'lib-bundle': { entries: { 'fs-extra': { 'fs-extra': 'fs-extra.js' } }, outputFiles: [] },
    };
    const controller = new AbortController();
    controller.abort();
    await expect(
      buildForFederation(makeConfig(), fedOptions, [], controller.signal)
    ).rejects.toThrow(/After shared bundles/);

    expect(fedOptions.federationCache.sharedEntryFiles).toEqual({ react: { react: 'react.js' } });
  });

  // An incomplete run makes the next rebuild re-run every plan, so a bundle that is still running
  // when its sibling fails would race that rebuild for the same bundle name.
  it('waits for every bundle before it rethrows a failed one', async () => {
    let slowFinished = false;
    const fedOptions = makeFedOptions({});
    bundled = {
      'fails-bundle': async () => {
        throw new Error('bundle failed');
      },
      'slow-bundle': async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
        slowFinished = true;
        return { entries: { slow: { slow: 'slow.js' } }, outputFiles: [] };
      },
    };

    await expect(buildForFederation(makeConfig(), fedOptions, [])).rejects.toThrow('bundle failed');

    expect(slowFinished).toBe(true);
    expect(fedOptions.federationCache.sharedRunIncomplete).toBe(true);
    expect(fedOptions.federationCache.sharedEntryFiles).toBeUndefined();
  });

  it('clears the incomplete mark once a run completes', async () => {
    const fedOptions = makeFedOptions({});
    bundled = { 'fails-bundle': async () => Promise.reject(new Error('bundle failed')) };
    await expect(buildForFederation(makeConfig(), fedOptions, [])).rejects.toThrow();

    bundled = {
      [bundleOf('react')]: { entries: { react: { react: 'react.js' } }, outputFiles: [] },
    };
    await buildForFederation(makeConfig(), fedOptions, []);

    expect(fedOptions.federationCache.sharedRunIncomplete).toBe(false);
    expect(fedOptions.federationCache.sharedEntryFiles).toEqual({ react: { react: 'react.js' } });
  });
});
