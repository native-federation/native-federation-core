import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { prepareSkipList } from '../config/default-skip-list.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { NFAdapterOptions } from '../domain/core/federation-options.contract.js';
import { createFederationCache } from './cache/federation-cache.js';
import { createFakeBuildAdapter } from './build/__test-helpers__/fake-build-adapter.js';

// The documented entry, unmocked: init -> build -> build({ modifiedFiles }), with only the bundler
// faked. federation-builder.spec.ts mocks normalize and both builds, and the chunks spec skips init,
// so this is the one row that runs what an adapter actually calls.

let workspaceRoot: string;

// The config file evaluates to a normalized config directly (no withNativeFederation import, so the
// temp workspace needs no node_modules). JSON cannot carry the skip list's Set, so it is rebuilt.
function writeConfig(config: Partial<NormalizedFederationConfig>) {
  const full = {
    $type: 'classic',
    name: 'mfe1',
    exposes: { './Home': { file: './src/home.ts' } },
    shared: {},
    sharedMappings: {},
    sharedMappingsConfig: {},
    skip: { ...prepareSkipList([]), strings: [] },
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
    ...config,
  };
  fs.writeFileSync(
    path.join(workspaceRoot, 'federation.config.mjs'),
    `const c = ${JSON.stringify(full)}; c.skip.strings = new Set(); export default c;`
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
    cache: createFederationCache(path.join(workspaceRoot, '.cache')),
    ...overrides,
  });

  it('builds in full, then rebuilds, and publishes what fb holds', async () => {
    writeConfig({ externals: ['host-sdk'] });
    const { federationBuilder } = await import('./federation-builder.js');
    const adapter = Object.assign(createFakeBuildAdapter({ io: nodeIo }), {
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
    expect(fb.externals).toEqual(expect.arrayContaining(['host-sdk', 'dev-client']));

    // The supplied cache is used, scoped by the config's name.
    expect(fb.options.federationCache.cachePath).toBe(path.join(workspaceRoot, '.cache', 'mfe1'));
    expect(fs.existsSync(path.join(workspaceRoot, '.cache', 'mfe1'))).toBe(true);
  });

  // The adapter may pass the cache object it built on before; the first build after init is
  // still a full one, so it sets every bundle up again.
  it('builds in full again after a second init with the same cache', async () => {
    writeConfig({});
    const { federationBuilder } = await import('./federation-builder.js');
    const adapter = createFakeBuildAdapter({ io: nodeIo });
    const params = { options: options(), adapter };

    await (await federationBuilder.init(params)).build();
    const setupsPerFullBuild = adapter.calls.setup.length;
    await (await federationBuilder.init(params)).build();

    expect(adapter.calls.setup).toHaveLength(2 * setupsPerFullBuild);
  });
});
