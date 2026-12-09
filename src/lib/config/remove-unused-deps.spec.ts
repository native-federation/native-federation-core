import { afterEach, describe, expect, it, vi } from 'vitest';
import { pruneMappings } from './remove-unused-deps.js';
import { logger } from '../utils/logger.js';
import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';
import type { UsedDependencies } from '../domain/utils/used-dependencies.contract.js';

const makeConfig = (sharedMappings: ImportToPath = {}): UnresolvedFederationConfig => ({
  name: 'app',
  exposes: {},
  shared: {},
  sharedMappings,
  mappingPackages: {},
  chunks: true,
  externals: [],
  chunkNames: { importPrefix: '@nf-internal', filePrefix: 'chunk-' },
  features: {
    ignoreUnusedDeps: true,
    integrityHashes: false,
    strictImports: false,
  },
});

const used = (
  internal: ImportToPath = {},
  mappingImports?: ReadonlyMap<string, string>
): UsedDependencies => ({ external: new Set(), internal, mappingImports });

// What publishedMappings decided is the published set; by default what the walk reached.
const run = (
  usedDeps: UsedDependencies,
  config: UnresolvedFederationConfig,
  published: ImportToPath = usedDeps.internal
) => pruneMappings(usedDeps, config, published);

describe('pruneMappings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replaces sharedMappings with the published set', () => {
    const result = run(
      used({ '@org/ui': '/ws/libs/ui/index.ts' }),
      makeConfig({ '@org/ui': '/ws/libs/ui/index.ts', '@org/data': '/ws/libs/data/index.ts' })
    );

    expect(result.sharedMappings).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
  });

  // angular-adapter#117 asked for exactly this signal: nine mappings, all pruned, nothing
  // failing. The spelling mismatch that is often the cause is reported from
  // resolveUsedMappings, which can name it — see get-used-dependencies.spec.ts.
  describe('all-mappings-pruned warning', () => {
    const allPruned =
      "No shared mapping is reachable from the entry points, so remoteEntry.json will ship without this workspace's libraries. To publish one anyway, list it in its package's secondaries.include.";

    it('warns when a non-empty mapping set is pruned to nothing, naming secondaries.include', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      expect(run(used(), makeConfig({ '@org/ui': '/ws/libs/ui/index.ts' })).sharedMappings).toEqual(
        {}
      );
      expect(warn).toHaveBeenCalledWith(allPruned);
    });

    it('stays quiet when the config declared no mappings to begin with', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      run(used(), makeConfig());

      expect(warn).not.toHaveBeenCalled();
    });

    it('stays quiet when at least one mapping is published', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      run(
        used({ '@org/reached': '/ws/libs/reached/index.ts' }),
        makeConfig({ '@org/ui': '/ws/libs/ui/index.ts' })
      );

      expect(warn).not.toHaveBeenCalled();
    });
  });

  // An external covers its subpaths, so the import stays bare and the import map has no key for
  // it: the warning is about what remoteEntry.json publishes, not about what reachability found.
  describe('subpath-of-a-published-mapping warning', () => {
    const subpath = /a subpath of the shared mapping '@org\/ui'/;
    const mappingImports = new Map([['@org/ui/button.js', 'libs/feature/index.ts']]);

    it('warns on a subpath of a reachable mapping, naming specifier and importer', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      run(used({ '@org/ui': '/ws/libs/ui/index.ts' }, mappingImports), makeConfig());

      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toMatch(subpath);
      expect(warn.mock.calls[0]?.[0]).toContain(
        "'libs/feature/index.ts' imports '@org/ui/button.js'"
      );
    });

    // Nothing reaches @org/ui, but its package's include publishes it anyway.
    it('warns on a subpath of a mapping published unreached', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      run(used({}, mappingImports), makeConfig(), { '@org/ui': '/ws/libs/ui/index.ts' });

      expect(warn).toHaveBeenCalledWith(expect.stringMatching(subpath));
    });

    // An unshared mapping is not external, so the bundler inlines the subpath and it works.
    it('stays silent for a subpath of a mapping that is not shared', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      run(used({}, mappingImports), makeConfig());

      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(subpath));
    });

    it('stays silent when a mapping is imported by its exact name', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      run(
        used(
          {
            '@org/ui': '/ws/libs/ui/index.ts',
            '@org/ui/button': '/ws/libs/ui/button/index.ts',
          },
          new Map([['@org/ui/button', 'libs/feature/index.ts']])
        ),
        makeConfig()
      );

      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('leaves the rest of the config untouched', () => {
    const config = makeConfig();

    const result = run(used(), config);

    expect(result.name).toBe('app');
    expect(result.features).toEqual(config.features);
  });
});
