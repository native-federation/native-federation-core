import { afterEach, describe, expect, it, vi } from 'vitest';
import { withNativeFederation } from './with-native-federation.js';
import { fromPackageJson } from './from-package-json.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import { MIGRATION_GUIDE } from './migration-guide.js';

describe('withNativeFederation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('applies defaults for an empty config', () => {
    const result = withNativeFederation({});

    expect(result).toMatchObject({
      $version: 'v5-next.3',
      name: '',
      exposes: {},
      sharedMappings: { patterns: null },
      sharedMappingsConfig: {},
      chunks: true,
      externals: [],
      features: {
        ignoreUnusedDeps: true,
        integrityHashes: false,
      },
    });
  });

  // The prefixes' only way in; normalize checks them.
  it('fills in the chunk prefixes, and passes configured ones on', () => {
    expect(withNativeFederation({}).chunkNames).toEqual({
      importPrefix: '@nf-internal',
      filePrefix: 'chunk-',
    });
    expect(withNativeFederation({ chunkNames: {} }).chunkNames).toEqual({
      importPrefix: '@nf-internal',
      filePrefix: 'chunk-',
    });
    expect(withNativeFederation({ chunkNames: { importPrefix: '@acme' } }).chunkNames).toEqual({
      importPrefix: '@acme',
      filePrefix: 'chunk-',
    });
    expect(withNativeFederation({ chunkNames: { filePrefix: '' } }).chunkNames).toEqual({
      importPrefix: '@nf-internal',
      filePrefix: '',
    });
  });

  // Normalize applies the default when the build starts.
  it('leaves shared out when the config has none', () => {
    expect(withNativeFederation({})).not.toHaveProperty('shared');
  });

  it('reads nothing while the config evaluates', () => {
    const calls = Object.entries(nodeIo)
      .filter(([, value]) => typeof value === 'function')
      .map(([name]) => vi.spyOn(nodeIo, name as keyof typeof nodeIo));

    withNativeFederation({ shared: fromPackageJson('package.json'), sharedMappings: [] });

    for (const call of calls) expect(call).not.toHaveBeenCalled();
  });

  // Normalize calls its get() when the build starts, with the workspace root.
  it('keeps a builder passed as shared', () => {
    const builder = fromPackageJson('package.json', { singleton: true }).only(['react']);

    expect(withNativeFederation({ shared: builder }).shared).toBe(builder);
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
      withNativeFederation({ ...extra, shared: shared as unknown as FederationConfig['shared'] })
    ).toThrow(
      "'shared' is a Promise, such as what fromPackageJson(...).get() returns. Leave .get() out; " +
        'core calls it with the workspace root.'
    );
  });

  it('passes plain shared data on as written', () => {
    const shared = { packages: { get: { singleton: true } } };

    expect(withNativeFederation({ shared }).shared).toEqual(shared);
  });

  it('resolves a builder passed as sharedMappings', () => {
    const result = withNativeFederation({
      sharedMappings: { get: () => [[['@org/*'], { singleton: true }]] },
    });

    expect(result.sharedMappings).toEqual({ patterns: ['@org/*'] });
  });

  it('normalizes string exposes into { file } entries and passes objects through', () => {
    const result = withNativeFederation({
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
    expect(withNativeFederation({}).shareScope).toBeUndefined();
    expect(withNativeFederation({ shareScope: 'custom' }).shareScope).toBe('custom');
  });

  it('normalizes declared packages with the mapping defaults', () => {
    const result = withNativeFederation({
      sharedMappings: [{ package: '@org/lib', singleton: false, pool: 'lib' }],
    });

    expect(result.sharedMappingPackages).toEqual({
      '@org/lib': { singleton: false, strictVersion: true, pool: 'lib' },
    });
  });

  // 'combined' was the explicit spelling of no build; v5 drops it, so 4.x never accepts it.
  it("rejects build: 'combined' on a mapping", () => {
    const config: FederationConfig = {
      sharedMappings: [[['@org/a'], { build: 'combined' } as never]],
    };

    expect(() => withNativeFederation(config)).toThrow(
      "Mapping '@org/a' sets build: 'combined'; a mapping takes 'separate' or 'package'."
    );
  });

  it('leaves sharedMappingPackages out without declarations', () => {
    expect(withNativeFederation({})).not.toHaveProperty('sharedMappingPackages');
  });

  it('rejects a declared prefix that is not a package name', () => {
    const config: FederationConfig = { sharedMappings: [{ package: '@org' }] };
    expect(() => withNativeFederation(config)).toThrow(
      "Shared mapping package '@org' is not a package name"
    );
  });

  // The package's config goes ahead of every pattern, so this one would never apply.
  it('rejects a config under a declared package', () => {
    const config: FederationConfig = {
      sharedMappings: [{ package: '@org/lib' }, [['@org/lib/testing'], { singleton: false }]],
    };
    expect(() => withNativeFederation(config)).toThrow(
      "Shared mapping config '@org/lib/testing' sits under declared package '@org/lib'"
    );
  });

  // A hand-written `[['@org/lib/*'], {}]` only selects, like the bare string the builder emits.
  it('accepts an empty config under a declared package', () => {
    const config: FederationConfig = {
      sharedMappings: [{ package: '@org/lib' }, [['@org/lib/*'], {}]],
    };
    expect(() => withNativeFederation(config)).not.toThrow();
  });

  // An untyped config from 4.9.0-next.1 can still carry it.
  it("rejects build: 'paths' on a mapping, pointing at .package()", () => {
    const config: FederationConfig = {
      sharedMappings: [[['@org/*'], { build: 'paths' } as never]],
    };
    expect(() => withNativeFederation(config)).toThrow(
      /Mapping '@org\/\*' sets build: 'paths'.*mappingsFromWorkspace\(\)\.package/
    );
  });

  it('normalizes mapping configs, defaulting to the current hardcoded behaviour', () => {
    const result = withNativeFederation({ sharedMappings: [[['@org/ui'], {}]] });

    expect(result.sharedMappingsConfig).toEqual({
      '@org/ui': { singleton: true, strictVersion: true },
    });
  });

  // D19: every mapping package has a version, so the flag that could turn it off is gone.
  it.each([true, false])('throws for features.mappingVersion: %s', mappingVersion => {
    expect(() =>
      withNativeFederation({
        sharedMappings: [[['@org/ui'], {}]],
        features: { mappingVersion } as FederationConfig['features'],
      })
    ).toThrow(
      "features.mappingVersion was removed in v5. Use a version in the library's package.json, " +
        'or .patch([name], { version }); strictVersion: false only relaxes the check. See ' +
        'https://native-federation.com/docs/v5/migration#shared-mappings.'
    );
  });

  it('keeps explicitly configured mapping values', () => {
    const result = withNativeFederation({
      sharedMappings: [
        [
          ['@org/ui'],
          {
            singleton: false,
            requiredVersion: '^2.0.0',
            shareScope: 'custom',
            pool: 'p1',
            includeSecondaries: { keepAll: true },
          },
        ],
      ],
    });

    expect(result.sharedMappingsConfig['@org/ui']).toEqual({
      singleton: false,
      strictVersion: true,
      requiredVersion: '^2.0.0',
      shareScope: 'custom',
      pool: 'p1',
      includeSecondaries: true,
    });
  });

  // The version it formats is only read at build time.
  it('carries an object-form requiredVersion through unresolved', () => {
    const result = withNativeFederation({
      sharedMappings: [[['@org/ui'], { requiredVersion: { range: '^' } }]],
    });

    expect(result.sharedMappingsConfig['@org/ui']).toEqual({
      singleton: true,
      strictVersion: true,
      requiredVersion: { range: '^' },
    });
  });

  it('respects explicit feature flags', () => {
    const result = withNativeFederation({
      features: { integrityHashes: true },
    });

    expect(result.features).toEqual({
      ignoreUnusedDeps: true,
      integrityHashes: true,
      strictImports: true,
    });
  });

  it.each([
    [undefined, true],
    [false, false],
  ])('reads strictImports %s as %s', (strictImports, expected) => {
    const result = withNativeFederation({ features: { strictImports } });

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

    const result = withNativeFederation({
      shared: { 'chart-lib': { build: 'package', preload: true } },
      features,
    } as FederationConfig);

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

    const result = withNativeFederation({
      features: { synthesizeCjsExports: value },
    } as FederationConfig);

    expect(result.features).not.toHaveProperty('synthesizeCjsExports');
    expect(warn).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });

  it('passes the configured name and externals through', () => {
    const result = withNativeFederation({ name: 'mfe1', externals: ['rxjs'] });

    expect(result.name).toBe('mfe1');
    expect(result.externals).toEqual(['rxjs']);
  });

  // D46: each builder's .skip() replaces it; an empty list throws too, so the field can go.
  it.each([[['rxjs']], [[]]])('throws for a top-level skip %o, naming the guide', skip => {
    const run = () => withNativeFederation({ skip } as FederationConfig);

    expect(run).toThrow("Top-level skip was removed in v5. Use each builder's .skip([...]).");
    expect(run).toThrow(`${MIGRATION_GUIDE}#skip-list`);
  });
});
