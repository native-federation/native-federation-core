import { describe, expect, it } from 'vitest';
import { planMappingBundles } from './mapping-bundle-plan.js';
import type {
  NormalizedFederationConfig,
  NormalizedMappingConfig,
} from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

function mappingCfg(overrides: Partial<NormalizedMappingConfig> = {}): NormalizedMappingConfig {
  return { singleton: true, strictVersion: false, ...overrides };
}

function config(
  sharedMappings: ImportToPath,
  sharedMappingsConfig: Record<string, NormalizedMappingConfig> = {},
  chunks = true,
  sharedMappingPackages?: Record<string, NormalizedMappingConfig>
): NormalizedFederationConfig {
  return {
    sharedMappings: mappingPackages(sharedMappings, {
      sharedMappingsConfig,
      sharedMappingPackages,
    }),
    chunks,
  } as NormalizedFederationConfig;
}

// Entries as specifier -> entry point, so an expectation reads like its fixture.
function plan(cfg: NormalizedFederationConfig) {
  return planMappingBundles(cfg).map(p => ({
    ...p,
    entries: Object.fromEntries(p.entries.map(e => [e.specifier, e.entryPoint])),
  }));
}

describe('planMappingBundles', () => {
  it('puts every unannotated mapping in one bundle, in declaration order', () => {
    const plans = plan(config({ '@org/a': './libs/a', '@org/b': './libs/b' }));

    expect(plans).toEqual([
      {
        bundleName: 'mapping-bundle',
        chunks: true,
        entries: { '@org/a': './libs/a', '@org/b': './libs/b' },
      },
    ]);
  });

  it("gives a 'separate' mapping a bundle of its own and leaves the rest together", () => {
    const plans = plan(
      config(
        { '@org/a': './libs/a', '@org/b': './libs/b' },
        { '@org/a': mappingCfg({ build: 'separate' }) }
      )
    );

    expect(plans).toEqual([
      { bundleName: 'mapping-org_a', chunks: true, entries: { '@org/a': './libs/a' } },
      { bundleName: 'mapping-bundle', chunks: true, entries: { '@org/b': './libs/b' } },
    ]);
  });

  // A wildcard mapping is expanded before this runs, and each expansion is a package of its own
  // (D36): until a declared package takes `build`, 'package' bundles them apart, as 'separate' does.
  it("bundles each mapping package apart under 'package' and each entry under 'separate'", () => {
    const expanded = { '@org/ui/button': './libs/ui/button', '@org/ui/card': './libs/ui/card' };

    expect(
      planMappingBundles(config(expanded, { '@org/ui/*': mappingCfg({ build: 'package' }) })).map(
        p => p.bundleName
      )
    ).toEqual(['mapping-org_ui_button', 'mapping-org_ui_card']);

    expect(
      planMappingBundles(config(expanded, { '@org/ui/*': mappingCfg({ build: 'separate' }) })).map(
        p => p.bundleName
      )
    ).toEqual(['mapping-org_ui_button', 'mapping-org_ui_card']);
  });

  // D36: 4.x bundled both under the npm-style name '@org/ui'.
  it("names a 'package' bundle after the mapping's package, not its npm-style name", () => {
    const plans = plan(
      config(
        { '@org/ui/a': './libs/a', '@org/ui/b': './libs/b' },
        { '@org/ui/*': mappingCfg({ build: 'package' }) }
      )
    );

    expect(plans.map(p => [p.bundleName, Object.keys(p.entries)])).toEqual([
      ['mapping-org_ui_a', ['@org/ui/a']],
      ['mapping-org_ui_b', ['@org/ui/b']],
    ]);
  });

  // A declaration says which entry points form one package; it selects no bundle, so declared
  // packages are bundled like any other mapping without a build.
  describe('declared packages', () => {
    const declared = (
      sharedMappings: ImportToPath,
      prefixes: string[],
      sharedMappingsConfig: Record<string, NormalizedMappingConfig> = {}
    ): NormalizedFederationConfig =>
      config(
        sharedMappings,
        sharedMappingsConfig,
        true,
        Object.fromEntries(prefixes.map(p => [p, mappingCfg()]))
      );

    // #213: Nx gives every entry point an exact key; the declaration joins them.
    it('bundles single- and multi-entry packages together in the default bundle', () => {
      const cfg = declared(
        {
          '@org/lib': './libs/lib',
          '@org/lib/testing': './libs/lib/testing',
          '@shared/utils': './libs/utils',
          '@org/other': './libs/other',
        },
        ['@org/lib', '@shared/utils']
      );

      expect(plan(cfg)).toEqual([
        {
          bundleName: 'mapping-bundle',
          chunks: true,
          entries: {
            '@org/lib': './libs/lib',
            '@org/lib/testing': './libs/lib/testing',
            '@shared/utils': './libs/utils',
            '@org/other': './libs/other',
          },
        },
      ]);
    });

    // The package's config outranks every pattern, so a build that would reach the mapping
    // through a pattern does not apply to it.
    it('ignores pattern builds for declared mappings and keeps them for the rest', () => {
      const cfg = declared(
        {
          '@org/a': './libs/a',
          '@org/ui/button': './libs/ui/button',
          '@shared/forms': './libs/forms',
          '@shared/forms/input': './libs/forms/input',
        },
        ['@shared/forms'],
        { '@org/ui/*': mappingCfg({ build: 'package' }), '*': mappingCfg({ build: 'separate' }) }
      );

      expect(
        planMappingBundles(cfg).map(p => [p.bundleName, p.entries.map(e => e.specifier)])
      ).toEqual([
        ['mapping-org_a', ['@org/a']],
        ['mapping-org_ui_button', ['@org/ui/button']],
        ['mapping-bundle', ['@shared/forms', '@shared/forms/input']],
      ]);
    });
  });

  // `chunks` is a setting of the bundle, so a mapping's value applies to everything built with it.
  describe('chunks', () => {
    const chunksOf = (cfg: NormalizedFederationConfig) =>
      planMappingBundles(cfg).map(p => [p.bundleName, p.chunks]);

    it('takes the global value when no mapping sets it', () => {
      expect(chunksOf(config({ '@org/a': './libs/a' }, {}, false))).toEqual([
        ['mapping-bundle', false],
      ]);
    });

    it("applies one mapping's value to the mappings that leave it unset", () => {
      const cfg = config(
        { '@org/a': './libs/a', '@org/b': './libs/b' },
        { '@org/b': mappingCfg({ chunks: false }) }
      );

      expect(chunksOf(cfg)).toEqual([['mapping-bundle', false]]);
    });

    it('accepts mappings that agree', () => {
      const cfg = config(
        { '@org/a': './libs/a', '@org/b': './libs/b' },
        { '@org/a': mappingCfg({ chunks: true }), '@org/b': mappingCfg({ chunks: true }) },
        false
      );

      expect(chunksOf(cfg)).toEqual([['mapping-bundle', true]]);
    });

    it('sets a bundle of its own apart from the global value', () => {
      const cfg = config(
        { '@org/a': './libs/a', '@org/b': './libs/b' },
        { '@org/a': mappingCfg({ build: 'separate', chunks: false }) }
      );

      expect(chunksOf(cfg)).toEqual([
        ['mapping-org_a', false],
        ['mapping-bundle', true],
      ]);
    });

    it('rejects two mappings in one bundle that disagree, naming both', () => {
      const cfg = config(
        { '@org/a': './libs/a', '@org/b': './libs/b' },
        { '@org/a': mappingCfg({ chunks: true }), '@org/b': mappingCfg({ chunks: false }) }
      );

      expect(() => planMappingBundles(cfg)).toThrow(
        /'@org\/a' \(chunks: true\) and '@org\/b' \(chunks: false\) are built in one bundle, 'mapping-bundle'/
      );
    });

    // D36: 4.x put both in 'mapping-org_ui', where their values had to agree.
    it("keeps two 'package' mappings that disagree apart, each in its own bundle", () => {
      const cfg = config(
        { '@org/ui/button': './libs/ui/button', '@org/ui/card': './libs/ui/card' },
        {
          '@org/ui/button': mappingCfg({ build: 'package', chunks: true }),
          '@org/ui/*': mappingCfg({ build: 'package', chunks: false }),
        }
      );

      expect(chunksOf(cfg)).toEqual([
        ['mapping-org_ui_button', true],
        ['mapping-org_ui_card', false],
      ]);
    });

    // A bundle name keeps only letters and digits, so two packages can spell one name.
    it('names the rename when two packages spell one bundle name and disagree', () => {
      const cfg = config(
        { '@org/ui/kit': './libs/a', '@org/ui-kit': './libs/b' },
        {
          '@org/ui/kit': mappingCfg({ build: 'package', chunks: true }),
          '@org/ui-kit': mappingCfg({ build: 'package', chunks: false }),
        }
      );

      expect(() => planMappingBundles(cfg)).toThrow(
        "are built in one bundle, 'mapping-org_ui_kit', which can only take one chunks setting. " +
          'Set the same value, or rename one paths key: their names differ only in characters a ' +
          'bundle name drops.'
      );
    });

    // Declared packages share the default bundle, so their values have to agree as well.
    it('rejects declared packages that disagree', () => {
      const cfg = config({ '@org/a': './libs/a', '@org/b': './libs/b' }, {}, true, {
        '@org/a': mappingCfg({ chunks: false }),
        '@org/b': mappingCfg({ chunks: true }),
      });

      expect(() => planMappingBundles(cfg)).toThrow(/'@org\/a' \(chunks: false\) and '@org\/b'/);
    });
  });

  it('plans nothing when there are no mappings', () => {
    expect(planMappingBundles(config({}))).toEqual([]);
  });
});
