import { afterEach, describe, expect, it, vi } from 'vitest';
import { withNativeFederation } from './with-native-federation.js';
import { fromPackageJson } from './from-package-json.js';
import { fromTsConfig } from '../typescript/from-ts-config.js';
import { versionFromPackageJson } from './version-from-package-json.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import { MIGRATION_GUIDE } from './migration-guide.js';

// A plain-JS config can omit `name`: withNativeFederation fills '' and normalize rejects it.
const declare = (config: Partial<FederationConfig>) =>
  withNativeFederation(config as FederationConfig);

describe('withNativeFederation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('applies defaults for an empty config', () => {
    const result = declare({});

    expect(result).toMatchObject({
      $version: 'v5-next.4',
      name: '',
      exposes: {},
      externals: [],
      platform: 'browser',
      features: {
        integrityHashes: false,
      },
    });
  });

  it('passes a node platform on', () => {
    expect(declare({ platform: 'node' }).platform).toBe('node');
  });

  // The prefix's only way in; normalize checks it.
  it('fills in the chunk file defaults, and passes configured ones on', () => {
    const defaults = { prefix: 'chunk-', relative: true };
    expect(declare({}).chunkFiles).toEqual(defaults);
    expect(declare({ chunkFiles: {} }).chunkFiles).toEqual(defaults);
    expect(declare({ chunkFiles: { prefix: '' } }).chunkFiles).toEqual({ ...defaults, prefix: '' });
    expect(declare({ chunkFiles: { relative: false } }).chunkFiles).toEqual({
      ...defaults,
      relative: false,
    });
  });

  // Normalize applies the default when the build starts.
  it('leaves shared and sharedMappings out when the config has none', () => {
    expect(declare({})).not.toHaveProperty('shared');
    expect(declare({})).not.toHaveProperty('sharedMappings');
  });

  it('reads nothing while the config evaluates', () => {
    const calls = Object.entries(nodeIo)
      .filter(([, value]) => typeof value === 'function')
      .map(([name]) => vi.spyOn(nodeIo, name as keyof typeof nodeIo));

    declare({
      version: versionFromPackageJson(),
      shared: fromPackageJson('package.json'),
      sharedMappings: fromTsConfig('tsconfig.json').package('@org/ui'),
    });

    for (const call of calls) expect(call).not.toHaveBeenCalled();
  });

  // Normalize calls its get() when the build starts, with the workspace root.
  it('keeps a builder passed as shared or sharedMappings', () => {
    const shared = fromPackageJson('package.json', { singleton: true }).only(['react']);
    const sharedMappings = fromTsConfig('tsconfig.json').only(['@org/ui']);

    const declared = declare({ shared, sharedMappings });

    expect(declared.shared).toBe(shared);
    expect(declared.sharedMappings).toBe(sharedMappings);
  });

  it('throws for a Promise as sharedMappings', () => {
    const pending = (fromTsConfig('tsconfig.json').get as () => Promise<unknown>)();

    expect(() =>
      declare({
        sharedMappings: pending as unknown as FederationConfig['sharedMappings'],
      })
    ).toThrow(
      "'sharedMappings' is a Promise, such as what fromTsConfig(...).get() returns. Leave .get() " +
        'out; core calls it with the workspace root.'
    );
  });

  it('throws for a Promise as version', () => {
    const pending = (versionFromPackageJson().get as () => Promise<unknown>)();

    expect(() => declare({ version: pending as unknown as string })).toThrow(
      "'version' is a Promise, such as what versionFromPackageJson(...).get() returns. Leave " +
        '.get() out; core calls it with the workspace root.'
    );
  });

  // A wrapper that calls get() itself, without the context, passes a rejected Promise. It is checked
  // first, so the error is this one and the rejection is handled (an unhandled one fails this spec).
  it.each<[string, Partial<FederationConfig>]>([
    ['alone', {}],
    ['before a top-level skip throws', { skip: ['x'] } as Partial<FederationConfig>],
  ])('throws for a Promise as shared, %s', (_, extra) => {
    const builder = fromPackageJson('package.json');
    const shared = (builder.get as () => Promise<unknown>)();

    expect(() =>
      declare({ ...extra, shared: shared as unknown as FederationConfig['shared'] })
    ).toThrow(
      "'shared' is a Promise, such as what fromPackageJson(...).get() returns. Leave .get() out; " +
        'core calls it with the workspace root.'
    );
  });

  it('passes plain shared data on as written', () => {
    const shared = { packages: { get: { singleton: true } } };

    expect(declare({ shared }).shared).toEqual(shared);
  });

  it('passes plain sharedMappings data on as written', () => {
    const sharedMappings = { packages: { '@org/ui': { entries: { '@org/ui': 'libs/ui' } } } };

    expect(declare({ sharedMappings }).sharedMappings).toBe(sharedMappings);
  });

  it('normalizes string exposes into { file } entries and passes objects through', () => {
    const result = declare({
      exposes: {
        './Cmp': './src/cmp.ts',
        './Other': { file: './src/other.ts', element: 'x-other' },
      },
    });

    expect(result.exposes).toEqual({
      './Cmp': { file: './src/cmp.ts' },
      './Other': { file: './src/other.ts', element: 'x-other' },
    });
  });

  it('includes shareScope only when configured', () => {
    expect(declare({}).shareScope).toBeUndefined();
    expect(declare({ shareScope: 'custom' }).shareScope).toBe('custom');
  });

  it('includes version only when configured, a builder unread', () => {
    const builder = versionFromPackageJson();

    expect(declare({})).not.toHaveProperty('version');
    expect(declare({ version: '' })).not.toHaveProperty('version');
    expect(declare({ version: '1.2.3' }).version).toBe('1.2.3');
    expect(declare({ version: builder }).version).toBe(builder);
  });

  it("throws for version: 'auto'", () => {
    expect(() => declare({ version: 'auto' })).toThrow(
      "version: 'auto' was removed in v5. Use version: versionFromPackageJson(). See " +
        'https://native-federation.com/docs/v5/migration#app-version.'
    );
  });

  // D19: every mapping package has a version, so the flag that could turn it off is gone.
  it.each([true, false])('throws for features.mappingVersion: %s', mappingVersion => {
    expect(() =>
      declare({
        features: { mappingVersion } as FederationConfig['features'],
      })
    ).toThrow(
      "features.mappingVersion was removed in v5. Use a version in the library's package.json, " +
        'or .patch([name], { version }); strictVersion: false only relaxes the check. See ' +
        'https://native-federation.com/docs/v5/migration#shared-mappings.'
    );
  });

  // The walk always decides what is published, so the switch that skipped it is gone.
  it.each([true, false])('throws for features.ignoreUnusedDeps: %s', ignoreUnusedDeps => {
    expect(() =>
      declare({
        features: { ignoreUnusedDeps } as FederationConfig['features'],
      })
    ).toThrow(
      'features.ignoreUnusedDeps was removed in v5. Use secondaries.include to publish what ' +
        'nothing imports. See https://native-federation.com/docs/v5/migration#ignore-unused-deps.'
    );
  });

  it('respects explicit feature flags', () => {
    const result = declare({
      features: { integrityHashes: true },
    });

    expect(result.features).toEqual({
      integrityHashes: true,
      strictImports: true,
    });
  });

  it.each([
    [undefined, true],
    [false, false],
  ])('reads strictImports %s as %s', (strictImports, expected) => {
    const result = declare({ features: { strictImports } });

    expect(result.features.strictImports).toBe(expected);
  });

  // The flags left the config; a config that still sets them builds dense without a word,
  // preload included (flat chunking used to warn that it preloads no chunks).
  it.each([
    [{ denseChunking: false, denseExternals: false }],
    [{ denseChunking: true }],
    [{ denseExternals: false }],
  ])('drops the removed dense flags for %j, silently', features => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);

    const result = declare({
      shared: { 'chart-lib': { build: 'package', preload: true } },
      features,
    } as Partial<FederationConfig>);

    expect(result.features).not.toHaveProperty('denseChunking');
    expect(result.features).not.toHaveProperty('denseExternals');
    expect(warn).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });

  // The CommonJS wrapper is always generated now; a config that still sets the key builds
  // without a word, and the key never reaches the normalized features (or the cache checksum).
  it.each([true, false])('drops a leftover synthesizeCjsExports: %s, silently', value => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);

    const result = declare({
      features: { synthesizeCjsExports: value },
    } as Partial<FederationConfig>);

    expect(result.features).not.toHaveProperty('synthesizeCjsExports');
    expect(warn).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });

  it('passes the configured name and externals through', () => {
    const result = declare({ name: 'mfe1', externals: ['rxjs'] });

    expect(result.name).toBe('mfe1');
    expect(result.externals).toEqual(['rxjs']);
  });

  // D46: each builder's .skip() replaces it; an empty list throws too, so the field can go.
  it.each([[['rxjs']], [[]]])('throws for a top-level skip %o, naming the guide', skip => {
    const run = () => declare({ skip } as Partial<FederationConfig>);

    expect(run).toThrow("Top-level skip was removed in v5. Use each builder's .skip([...]).");
    expect(run).toThrow(`${MIGRATION_GUIDE}#skip-list`);
  });

  // D75: chunks is set per package; the exposed modules always split.
  it.each([true, false])('throws for a top-level chunks: %s, naming the guide', chunks => {
    const run = () => declare({ chunks } as Partial<FederationConfig>);

    expect(run).toThrow(
      "Top-level chunks was removed in v5. Use chunks per package, fromPackageJson('package.json', " +
        "{ chunks }) or fromTsConfig('tsconfig.json', { chunks }); the exposed modules always " +
        `split. See ${MIGRATION_GUIDE}#chunks.`
    );
  });

  it('writes no top-level chunks', () => {
    expect(declare({})).not.toHaveProperty('chunks');
  });
});
