import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { removeUnusedDeps } from './remove-unused-deps.js';
import { logger } from '../utils/logger.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { prepareSkipList } from './default-skip-list.js';
import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { NormalizedExternalConfig } from '../domain/config/external-config.contract.js';
import type { UsedDependencies } from '../domain/utils/used-dependencies.contract.js';
import { reversed, TWO_KEYS } from './__test-helpers__/two-keys.js';

const external = (overrides: Partial<NormalizedExternalConfig> = {}): NormalizedExternalConfig => ({
  singleton: false,
  strictVersion: false,
  requiredVersion: 'auto',
  chunks: true,
  platform: 'browser',
  build: 'default',
  ...overrides,
});

const makeConfig = (
  shared: UnresolvedFederationConfig['shared'],
  overrides: Partial<UnresolvedFederationConfig> = {}
): UnresolvedFederationConfig => ({
  name: 'app',
  exposes: {},
  shared,
  sharedMappings: {},
  sharedMappingsConfig: {},
  skip: { strings: new Set(), functions: [], regexps: [] },
  chunks: true,
  externals: [],
  chunkNames: { importPrefix: '@nf-internal', filePrefix: 'chunk-' },
  features: {
    mappingVersion: true,
    ignoreUnusedDeps: true,
    denseChunking: true,
    denseExternals: true,
    integrityHashes: false,
    strictImports: false,
  },
  ...overrides,
});

const WS = path.resolve('/ws');

const run = (used: UsedDependencies, config: UnresolvedFederationConfig, io = createMemoryIo()) =>
  removeUnusedDeps(used, config, { io, workspaceRoot: WS });

describe('removeUnusedDeps', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps only shared deps that are actually used externally', () => {
    const used: UsedDependencies = {
      external: new Set(['keep']),
      internal: {},
      internalKeys: new Map(),
    };
    const config = makeConfig({ keep: external(), drop: external() });

    const result = run(used, config);

    expect(Object.keys(result.shared)).toEqual(['keep']);
  });

  // 'keepAll' is what puts includeSecondaries on the package AND on every secondary share-utils
  // discovered for it, so the flag is read per package family.
  describe('includeSecondaries (keepAll)', () => {
    it('keeps an unreached secondary of a package that is reached', () => {
      const used: UsedDependencies = {
        external: new Set(['@ng/core']),
        internal: {},
        internalKeys: new Map(),
      };
      const config = makeConfig({
        '@ng/core': external({ includeSecondaries: true }),
        '@ng/core/rxjs-interop': external({ includeSecondaries: true }),
      });

      const result = run(used, config);

      expect(Object.keys(result.shared)).toEqual(['@ng/core', '@ng/core/rxjs-interop']);
    });

    it('keeps the package root when only a secondary is reached', () => {
      const used: UsedDependencies = {
        external: new Set(['@ng/core/rxjs-interop']),
        internal: {},
        internalKeys: new Map(),
      };
      const config = makeConfig({
        '@ng/core': external({ includeSecondaries: true }),
        '@ng/core/rxjs-interop': external({ includeSecondaries: true }),
      });

      const result = run(used, config);

      expect(Object.keys(result.shared)).toEqual(['@ng/core', '@ng/core/rxjs-interop']);
    });

    // Without this, keepAll on every package turns ignoreUnusedDeps into a no-op.
    it('drops a whole family that nothing reaches', () => {
      const used: UsedDependencies = {
        external: new Set(['rxjs']),
        internal: {},
        internalKeys: new Map(),
      };
      const config = makeConfig({
        rxjs: external({ includeSecondaries: true }),
        '@ng/core': external({ includeSecondaries: true }),
        '@ng/core/rxjs-interop': external({ includeSecondaries: true }),
      });

      const result = run(used, config);

      expect(Object.keys(result.shared)).toEqual(['rxjs']);
    });

    it('reads unscoped package families the same way', () => {
      const used: UsedDependencies = {
        external: new Set(['lodash/fp']),
        internal: {},
        internalKeys: new Map(),
      };
      const config = makeConfig({
        lodash: external({ includeSecondaries: true }),
        'lodash/fp': external({ includeSecondaries: true }),
        moment: external({ includeSecondaries: true }),
      });

      const result = run(used, config);

      expect(Object.keys(result.shared)).toEqual(['lodash', 'lodash/fp']);
    });
  });

  it('preserves the meta object of retained dependencies', () => {
    const used: UsedDependencies = {
      external: new Set(['keep']),
      internal: {},
      internalKeys: new Map(),
    };
    const meta = external({ singleton: true, requiredVersion: '^1.0.0' });
    const config = makeConfig({ keep: meta });

    const result = run(used, config);

    expect(result.shared['keep']).toEqual(meta);
  });

  it('replaces sharedMappings with the used internal mappings', () => {
    const used: UsedDependencies = {
      external: new Set(),
      internal: { '@org/ui': '/ws/libs/ui/index.ts' },
      internalKeys: new Map([['@org/ui', '@org/ui']]),
    };
    const config = makeConfig({});

    const result = run(used, config);

    expect(result.sharedMappings).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
  });

  // Issue #100: a host that exposes almost nothing still has to advertise its catalog.
  it('keeps an opted-out mapping the reachability walk never reached', () => {
    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig(
      {},
      {
        sharedMappings: { '@org/ui': '/ws/libs/ui/index.ts' },
        sharedMappingsConfig: {
          '@org/ui': {
            singleton: true,
            strictVersion: true,
            includeSecondaries: true,
          },
        },
      }
    );

    const result = run(used, config);

    expect(result.sharedMappings).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
  });

  it('still prunes a mapping that did not opt out', () => {
    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig(
      {},
      {
        sharedMappings: { '@org/ui': '/ws/libs/ui/index.ts' },
        sharedMappingsConfig: { '@org/ui': { singleton: true, strictVersion: true } },
      }
    );

    const result = run(used, config);

    expect(result.sharedMappings).toEqual({});
  });

  it('merges opted-out mappings with the reachable ones', () => {
    const used: UsedDependencies = {
      external: new Set(),
      internal: { '@org/reached': '/ws/libs/reached/index.ts' },
      internalKeys: new Map([['@org/reached', '@org/reached']]),
    };
    const config = makeConfig(
      {},
      {
        sharedMappings: { '@org/ui': '/ws/libs/ui/index.ts' },
        sharedMappingsConfig: {
          '@org/ui': {
            singleton: true,
            strictVersion: true,
            includeSecondaries: true,
          },
        },
      }
    );

    const result = run(used, config);

    expect(result.sharedMappings).toEqual({
      '@org/ui': '/ws/libs/ui/index.ts',
      '@org/reached': '/ws/libs/reached/index.ts',
    });
  });

  // The whole point of resolveGlob: no reachability input at all, yet the catalog survives.
  it('expands a wildcard mapping from disk when resolveGlob is set', () => {
    const io = createMemoryIo()
      .setFile(path.join(WS, 'libs/ui/button/index.ts'), '')
      .setFile(path.join(WS, 'libs/ui/card/index.ts'), '');

    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig(
      {},
      {
        sharedMappings: { '@org/ui/*': path.join(WS, 'libs/ui/*/index.ts') },
        sharedMappingsConfig: {
          '@org/ui/*': {
            singleton: true,
            strictVersion: true,
            includeSecondaries: true,
            resolveGlob: true,
          },
        },
      }
    );

    expect(run(used, config, io).sharedMappings).toEqual({
      '@org/ui/button': path.join(WS, 'libs/ui/button/index.ts'),
      '@org/ui/card': path.join(WS, 'libs/ui/card/index.ts'),
    });
  });

  // D40: before, the later key won.
  describe('one specifier from two kept keys', () => {
    const keepAll = (keys: Record<string, string>) =>
      makeConfig(
        {},
        {
          sharedMappings: Object.fromEntries(
            Object.entries(keys).map(([key, target]) => [key, path.join(WS, target)])
          ),
          sharedMappingsConfig: Object.fromEntries(
            Object.keys(keys).map(key => [
              key,
              { singleton: true, strictVersion: true, includeSecondaries: true, resolveGlob: true },
            ])
          ),
        }
      );
    const ioWith = (files: readonly string[]) => {
      const io = createMemoryIo();
      for (const file of files) io.setFile(path.join(WS, file), '');
      return io;
    };
    const unused: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };

    describe.each(Object.entries(TWO_KEYS))('%s', (_, { files, keys, specifier, resolves }) => {
      it.each([
        ['as listed', keys],
        ['reversed', reversed(keys)],
      ])('keeps the file TypeScript resolves, keys %s', (_order, order) => {
        const result = run(unused, keepAll(order), ioWith(files));
        expect(result.sharedMappings[specifier]).toBe(path.join(WS, resolves));
      });
    });

    it.each([
      [{ '@x/*': 'libs/a/*', '@x/*/core': 'libs/b/*/core.ts' }, 'libs/a/thing/core.ts'],
      [{ '@x/*/core': 'libs/b/*/core.ts', '@x/*': 'libs/a/*' }, 'libs/b/thing/core.ts'],
    ])('of two equal prefixes keeps the key listed first: %o', (keys, resolves) => {
      const io = ioWith(['libs/a/thing/core.ts', 'libs/b/thing/core.ts']);
      const result = run(unused, keepAll(keys), io);
      expect(result.sharedMappings['@x/thing/core']).toBe(path.join(WS, resolves));
    });

    // A reached entry no longer always wins: it ranks by the key the walk marked it through.
    it('ranks a reached entry by the key it was marked through', () => {
      const { files, keys } = TWO_KEYS['exact key vs wildcard'];
      const used: UsedDependencies = {
        external: new Set(),
        internal: { '@org/ui/button': path.join(WS, 'libs/ui/src/button.ts') },
        internalKeys: new Map([['@org/ui/button', '@org/ui/*']]),
      };
      const config = keepAll({ '@org/ui/button': keys['@org/ui/button'] });
      const result = run(used, config, ioWith(files));
      expect(result.sharedMappings['@org/ui/button']).toBe(path.join(WS, 'libs/other/button.ts'));
    });
  });

  // The two sources are unioned, so reachability still contributes what expansion refused. That
  // is the mechanic, not an endorsement: a non-barrel specifier like this one is rejected later
  // by assertBarrelMappings — see normalize-options.spec.ts.
  it('lets reachability add a deep import that expansion refused', () => {
    const io = createMemoryIo()
      .setFile(path.join(WS, 'libs/ui/button/index.ts'), '')
      .setFile(path.join(WS, 'libs/ui/button/button.component.ts'), '');

    const used: UsedDependencies = {
      external: new Set(),
      internal: {
        '@org/ui/button/button.component': path.join(WS, 'libs/ui/button/button.component.ts'),
      },
      internalKeys: new Map([['@org/ui/button/button.component', '@org/ui/*']]),
    };
    const config = makeConfig(
      {},
      {
        sharedMappings: { '@org/ui/*': path.join(WS, 'libs/ui/*') },
        sharedMappingsConfig: {
          '@org/ui/*': {
            singleton: true,
            strictVersion: true,
            includeSecondaries: true,
            resolveGlob: true,
          },
        },
      }
    );

    expect(run(used, config, io).sharedMappings).toEqual({
      '@org/ui/button': path.join(WS, 'libs/ui/button/index.ts'),
      '@org/ui/button/button.component': path.join(WS, 'libs/ui/button/button.component.ts'),
    });
  });

  it('warns when an expanded wildcard matches nothing on disk', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig(
      {},
      {
        sharedMappings: { '@org/ui/*': path.join(WS, 'libs/ui/*/index.ts') },
        sharedMappingsConfig: {
          '@org/ui/*': {
            singleton: true,
            strictVersion: true,
            includeSecondaries: true,
            resolveGlob: true,
          },
        },
      }
    );

    expect(run(used, config).sharedMappings).toEqual({});
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('matched no files'));
  });

  // Without resolveGlob there is nothing that can turn the pattern into entry points.
  it('warns and prunes a wildcard mapping that opted out without resolveGlob', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig(
      {},
      {
        sharedMappings: { '@org/ui/*': '/ws/libs/ui/*' },
        sharedMappingsConfig: {
          '@org/ui/*': {
            singleton: true,
            strictVersion: true,
            includeSecondaries: true,
          },
        },
      }
    );

    const result = run(used, config);

    expect(result.sharedMappings).toEqual({});
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('@org/ui/*'));
  });

  // The two halves read one normalized flag but act on it differently: a mapping opts out of
  // reachability entirely (issue #100 -- a host advertises a catalog it does not import itself),
  // while a shared external only opts its secondaries out of it.
  it('keeps an unreached mapping but not an unreached shared external', () => {
    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig(
      { lib: external({ includeSecondaries: true }) },
      {
        sharedMappings: { '@org/ui': '/ws/libs/ui/index.ts' },
        sharedMappingsConfig: {
          '@org/ui': { singleton: true, strictVersion: true, includeSecondaries: true },
        },
      }
    );

    const result = run(used, config);

    expect(Object.keys(result.shared)).toEqual([]);
    expect(result.sharedMappings).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
  });

  // The skip list only ever saw the raw pattern, so expanded imports must be re-checked.
  it('applies the skip list to expanded wildcard mappings', () => {
    const io = createMemoryIo()
      .setFile(path.join(WS, 'libs/ui/button/index.ts'), '')
      .setFile(path.join(WS, 'libs/ui/internal/index.ts'), '');

    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig(
      {},
      {
        skip: prepareSkipList(['@org/ui/internal']),
        sharedMappings: { '@org/ui/*': path.join(WS, 'libs/ui/*/index.ts') },
        sharedMappingsConfig: {
          '@org/ui/*': {
            singleton: true,
            strictVersion: true,
            includeSecondaries: true,
            resolveGlob: true,
          },
        },
      }
    );

    expect(run(used, config, io).sharedMappings).toEqual({
      '@org/ui/button': path.join(WS, 'libs/ui/button/index.ts'),
    });
  });

  // Same gap on the reachability side: those imports are wildcard-substituted too.
  it('applies the skip list to reachability-resolved mappings', () => {
    const used: UsedDependencies = {
      external: new Set(),
      internal: {
        '@org/ui/button': '/ws/libs/ui/button/index.ts',
        '@org/ui/internal': '/ws/libs/ui/internal/index.ts',
      },
      internalKeys: new Map([
        ['@org/ui/button', '@org/ui/*'],
        ['@org/ui/internal', '@org/ui/*'],
      ]),
    };
    const config = makeConfig({}, { skip: prepareSkipList(['@org/ui/internal']) });

    expect(run(used, config).sharedMappings).toEqual({
      '@org/ui/button': '/ws/libs/ui/button/index.ts',
    });
  });

  // angular-adapter#117 asked for exactly this signal: nine mappings, all pruned, nothing
  // failing. The spelling mismatch that is often the cause is reported from
  // resolveUsedMappings, which can name it — see get-used-dependencies.spec.ts.
  describe('all-mappings-pruned warning', () => {
    const allPruned = /No shared mapping is reachable/;

    it('warns when a non-empty mapping set is pruned to nothing', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
      const config = makeConfig({}, { sharedMappings: { '@org/ui': '/ws/libs/ui/index.ts' } });

      expect(run(used, config).sharedMappings).toEqual({});
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(allPruned));
    });

    it('stays quiet when the config declared no mappings to begin with', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };

      run(used, makeConfig({}));

      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(allPruned));
    });

    it('stays quiet when at least one mapping survives', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const used: UsedDependencies = {
        external: new Set(),
        internal: { '@org/reached': '/ws/libs/reached/index.ts' },
        internalKeys: new Map([['@org/reached', '@org/reached']]),
      };
      const config = makeConfig({}, { sharedMappings: { '@org/ui': '/ws/libs/ui/index.ts' } });

      run(used, config);

      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(allPruned));
    });
  });

  // An external covers its subpaths, so the import stays bare and the import map has no key for
  // it: the warning is about what remoteEntry.json publishes, not about what reachability found.
  describe('subpath-of-a-published-mapping warning', () => {
    const subpath = /a subpath of the shared mapping '@org\/ui'/;
    const mappingImports = new Map([['@org/ui/button.js', 'libs/feature/index.ts']]);

    it('warns on a subpath of a reachable mapping, naming specifier and importer', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const used: UsedDependencies = {
        external: new Set(),
        internal: { '@org/ui': '/ws/libs/ui/index.ts' },
        internalKeys: new Map([['@org/ui', '@org/ui']]),
        mappingImports,
      };

      run(used, makeConfig({}));

      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toMatch(subpath);
      expect(warn.mock.calls[0]?.[0]).toContain(
        "'libs/feature/index.ts' imports '@org/ui/button.js'"
      );
    });

    // Nothing reaches @org/ui, but includeSecondaries publishes it anyway.
    it('warns on a subpath of a mapping kept only by includeSecondaries', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const used: UsedDependencies = {
        external: new Set(),
        internal: {},
        internalKeys: new Map(),
        mappingImports,
      };
      const config = makeConfig(
        {},
        {
          sharedMappings: { '@org/ui': '/ws/libs/ui/index.ts' },
          sharedMappingsConfig: {
            '@org/ui': { singleton: true, strictVersion: true, includeSecondaries: true },
          },
        }
      );

      run(used, config);

      expect(warn).toHaveBeenCalledWith(expect.stringMatching(subpath));
    });

    // A skipped mapping is not external, so the bundler inlines the subpath and it works.
    it('stays silent for a subpath of a skipped mapping', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const used: UsedDependencies = {
        external: new Set(),
        internal: { '@org/ui': '/ws/libs/ui/index.ts' },
        internalKeys: new Map([['@org/ui', '@org/ui']]),
        mappingImports,
      };

      run(used, makeConfig({}, { skip: prepareSkipList(['@org/ui']) }));

      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(subpath));
    });

    it('stays silent when a mapping is imported by its exact name', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const used: UsedDependencies = {
        external: new Set(),
        internal: {
          '@org/ui': '/ws/libs/ui/index.ts',
          '@org/ui/button': '/ws/libs/ui/button/index.ts',
        },
        internalKeys: new Map([
          ['@org/ui', '@org/ui'],
          ['@org/ui/button', '@org/ui/button'],
        ]),
        mappingImports: new Map([['@org/ui/button', 'libs/feature/index.ts']]),
      };

      run(used, makeConfig({}));

      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('does not mutate the original config', () => {
    const used: UsedDependencies = {
      external: new Set(['keep']),
      internal: {},
      internalKeys: new Map(),
    };
    const config = makeConfig({ keep: external(), drop: external() });

    run(used, config);

    expect(Object.keys(config.shared)).toEqual(['keep', 'drop']);
  });

  it('leaves the rest of the config untouched', () => {
    const used: UsedDependencies = { external: new Set(), internal: {}, internalKeys: new Map() };
    const config = makeConfig({});

    const result = run(used, config);

    expect(result.name).toBe('app');
    expect(result.features).toEqual(config.features);
  });
});
