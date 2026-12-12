import { afterEach, describe, expect, it, vi } from 'vitest';
import { publishedMappings, warnOnPublishedMappings } from './published-mappings.js';
import { logger } from '../../utils/logger.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import { mappingEntryOf } from '../select-mappings.js';
import type { MappingPackageConfig } from '../../domain/config/federation-config.contract.js';

const publish = (
  packages: Record<string, MappingPackageConfig>,
  reached: string[],
  listed: string[] = []
) =>
  Object.keys(
    publishedMappings(
      Object.fromEntries(reached.map(s => [s, `/ws/${s}.ts`])),
      Object.fromEntries(listed.map(s => [s, `/ws/${s}.ts`])),
      mappingEntryOf(packages)
    )
  );

const GROUP = { entries: { '@org/ui': 'libs/ui/index.ts', '@org/ui/*': 'libs/ui/*/index.ts' } };
const STAR = { entries: { '@org/ui/*': 'libs/ui/*/index.ts' } };

describe('publishedMappings', () => {
  it('publishes what is reached and prunes what is only listed', () => {
    expect(publish({ '@org/ui': GROUP }, ['@org/ui/a'], ['@org/ui', '@org/ui/b'])).toEqual([
      '@org/ui/a',
    ]);
  });

  it('publishes every listed entry of a group once one is reached, with prune: false', () => {
    const pkg = { ...GROUP, secondaries: { prune: false } };

    expect(publish({ '@org/ui': pkg }, ['@org/ui/a'], ['@org/ui', '@org/ui/b'])).toEqual([
      '@org/ui',
      '@org/ui/b',
      '@org/ui/a',
    ]);
    expect(publish({ '@org/ui': pkg }, [], ['@org/ui', '@org/ui/b'])).toEqual([]);
  });

  // Each match of a * packages key is a package reached only by itself.
  it('widens nothing with prune: false on a * package', () => {
    const pkg = { ...STAR, secondaries: { prune: false } };

    expect(publish({ '@org/ui/*': pkg }, ['@org/ui/a'], ['@org/ui/b'])).toEqual(['@org/ui/a']);
  });

  it('publishes an included entry unreached, a pattern include as a filter', () => {
    const pkg = { ...STAR, secondaries: { include: ['@org/ui/b*'] } };

    expect(publish({ '@org/ui/*': pkg }, [], ['@org/ui/a', '@org/ui/b', '@org/ui/bb'])).toEqual([
      '@org/ui/b',
      '@org/ui/bb',
    ]);
  });

  it('lets exclude win over include and the walk', () => {
    const pkg = { ...STAR, secondaries: { include: ['@org/ui/*'], exclude: ['@org/ui/a'] } };

    expect(publish({ '@org/ui/*': pkg }, ['@org/ui/a'], ['@org/ui/b'])).toEqual(['@org/ui/b']);
  });

  it("reads each specifier's own package", () => {
    const packages = {
      '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts' } },
      '@org/data': {
        entries: { '@org/data': 'libs/data/index.ts' },
        secondaries: { include: ['@org/data'] },
      },
    };

    expect(publish(packages, [], ['@org/ui', '@org/data'])).toEqual(['@org/data']);
  });
});

describe('warnOnPublishedMappings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const warnings = (
    table: ImportToPath,
    published: ImportToPath,
    mappingImports: ReadonlyMap<string, string> = new Map(),
    externals: readonly string[] = []
  ) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnOnPublishedMappings(table, published, mappingImports, externals);
    return warn;
  };

  // angular-adapter#117 asked for exactly this signal: nine mappings, all pruned, nothing
  // failing. The spelling mismatch that is often the cause is reported from the walk, which can
  // name it — see walk.spec.ts.
  describe('all-mappings-pruned warning', () => {
    const allPruned =
      "No shared mapping is reachable from the entry points, so remoteEntry.json will ship without this workspace's libraries. To publish one anyway, list it in its package's secondaries.include.";

    it('warns when a non-empty mapping set is pruned to nothing, naming secondaries.include', () => {
      expect(warnings({ '@org/ui': '/ws/libs/ui/index.ts' }, {})).toHaveBeenCalledWith(allPruned);
    });

    it('stays quiet when the config declared no mappings to begin with', () => {
      expect(warnings({}, {})).not.toHaveBeenCalled();
    });

    it('stays quiet when at least one mapping is published', () => {
      expect(
        warnings(
          { '@org/ui': '/ws/libs/ui/index.ts' },
          { '@org/reached': '/ws/libs/reached/index.ts' }
        )
      ).not.toHaveBeenCalled();
    });
  });

  // An external covers its subpaths, so the import stays bare and the import map has no key for
  // it: the warning is about what remoteEntry.json publishes, not about what the walk reached.
  describe('subpath-of-a-published-mapping warning', () => {
    const subpath = /a subpath of the shared mapping '@org\/ui'/;
    const mappingImports = new Map([['@org/ui/button.js', 'libs/feature/index.ts']]);

    // Reached or only included: the published set decides.
    it('warns on a subpath of a published mapping, naming specifier and importer', () => {
      const warn = warnings({}, { '@org/ui': '/ws/libs/ui/index.ts' }, mappingImports);

      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toMatch(subpath);
      expect(warn.mock.calls[0]?.[0]).toContain(
        "'libs/feature/index.ts' imports '@org/ui/button.js'"
      );
    });

    // Something else provides an external at runtime, so the import map needs no key for it.
    it.each([['@org/ui/button.js'], ['@org/ui/*']])(
      'stays silent for a subpath an external matches (externals: %s)',
      external => {
        const warn = warnings({}, { '@org/ui': '/ws/libs/ui/index.ts' }, mappingImports, [
          external,
        ]);

        expect(warn).not.toHaveBeenCalled();
      }
    );

    // An unshared mapping is not external, so the bundler inlines the subpath and it works.
    it('stays silent for a subpath of a mapping that is not shared', () => {
      expect(warnings({}, {}, mappingImports)).not.toHaveBeenCalledWith(
        expect.stringMatching(subpath)
      );
    });

    it('stays silent when a mapping is imported by its exact name', () => {
      expect(
        warnings(
          {},
          {
            '@org/ui': '/ws/libs/ui/index.ts',
            '@org/ui/button': '/ws/libs/ui/button/index.ts',
          },
          new Map([['@org/ui/button', 'libs/feature/index.ts']])
        )
      ).not.toHaveBeenCalled();
    });
  });
});
