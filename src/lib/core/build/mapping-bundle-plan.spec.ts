import { describe, expect, it } from 'vitest';
import { planMappingBundles } from './mapping-bundle-plan.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import {
  type FixturePackages,
  mappingPackages,
} from '../../config/__test-helpers__/mapping-packages.js';

type MappingCfg = FixturePackages[string];

function mappingCfg(overrides: MappingCfg = {}): MappingCfg {
  return { singleton: true, strictVersion: false, ...overrides };
}

function config(
  sharedMappings: ImportToPath,
  packages: FixturePackages = {},
  chunks = true
): NormalizedFederationConfig {
  return {
    sharedMappings: mappingPackages(sharedMappings, packages),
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

  // A wildcard mapping is expanded before this runs, and each expansion is a package of its own.
  // D36: 4.x bundled both under the npm-style name '@org/ui'.
  it.each(['package', 'separate'] as const)("bundles each expansion apart under '%s'", build => {
    const expanded = { '@org/ui/button': './libs/ui/button', '@org/ui/card': './libs/ui/card' };
    const plans = plan(config(expanded, { '@org/ui/*': mappingCfg({ build }) }));

    expect(plans.map(p => [p.bundleName, Object.keys(p.entries)])).toEqual([
      ['mapping-org_ui_button', ['@org/ui/button']],
      ['mapping-org_ui_card', ['@org/ui/card']],
    ]);
  });

  // A package with several entries, as `.package()` or a hand-written object makes one.
  describe('packages of several entries', () => {
    const grouped = (sharedMappings: ImportToPath, packages: FixturePackages) =>
      config(sharedMappings, packages);

    // #213: Nx gives every entry point an exact key; the package joins them.
    it('bundles them with the other mappings when they set no build', () => {
      const cfg = grouped(
        {
          '@org/lib': './libs/lib',
          '@org/lib/testing': './libs/lib/testing',
          '@shared/utils': './libs/utils',
          '@org/other': './libs/other',
        },
        { '@org/lib': mappingCfg(), '@shared/utils': mappingCfg() }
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

    // The helper refuses .package('@org'); a hand-written object may group a scope.
    it("bundles a package's entries in one bundle under build: 'package'", () => {
      const cfg = grouped(
        { '@org/x': './libs/x', '@org/y': './libs/y' },
        { '@org': mappingCfg({ build: 'package' }) }
      );

      expect(plan(cfg)).toEqual([
        {
          bundleName: 'mapping-org',
          chunks: true,
          entries: { '@org/x': './libs/x', '@org/y': './libs/y' },
        },
      ]);
    });

    it("bundles each entry apart under build: 'separate'", () => {
      const cfg = grouped(
        { '@org/x': './libs/x', '@org/y': './libs/y' },
        { '@org': mappingCfg({ build: 'separate' }) }
      );

      expect(planMappingBundles(cfg).map(p => p.bundleName)).toEqual([
        'mapping-org_x',
        'mapping-org_y',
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

    // Packages of several entries share the default bundle, so their values have to agree too.
    it('rejects packages of several entries that disagree', () => {
      const cfg = config(
        { '@org/a/x': './libs/a/x', '@org/a/y': './libs/a/y', '@org/b/x': './libs/b/x' },
        { '@org/a': mappingCfg({ chunks: false }), '@org/b': mappingCfg({ chunks: true }) }
      );

      expect(() => planMappingBundles(cfg)).toThrow(
        /'@org\/a\/x' \(chunks: false\) and '@org\/b\/x'/
      );
    });
  });

  it('plans nothing when there are no mappings', () => {
    expect(planMappingBundles(config({}))).toEqual([]);
  });
});
