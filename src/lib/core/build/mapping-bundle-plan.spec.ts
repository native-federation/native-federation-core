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

// Each package as its entries, specifier -> entry point, so an expectation reads like its fixture.
function plan(cfg: NormalizedFederationConfig) {
  return planMappingBundles(cfg).map(p => ({
    ...p,
    packages: Object.fromEntries(
      Object.entries(p.packages).map(([name, pkg]) => [name, pkg.entryPoints])
    ),
  }));
}

describe('planMappingBundles', () => {
  it('gives every mapping package a bundle of its own, in declaration order', () => {
    const plans = plan(config({ '@org/a': './libs/a', '@org/b': './libs/b' }));

    expect(plans).toEqual([
      {
        bundleName: 'mapping-org_a',
        chunks: true,
        packages: { '@org/a': { '@org/a': './libs/a' } },
      },
      {
        bundleName: 'mapping-org_b',
        chunks: true,
        packages: { '@org/b': { '@org/b': './libs/b' } },
      },
    ]);
  });

  // A wildcard mapping is expanded before this runs, and each expansion is a package of its own.
  // D36: 4.x bundled both under the npm-style name '@org/ui'.
  it('bundles each expansion apart', () => {
    const expanded = { '@org/ui/button': './libs/ui/button', '@org/ui/card': './libs/ui/card' };
    const plans = plan(config(expanded, { '@org/ui/*': mappingCfg({ build: 'package' }) }));

    expect(plans.map(p => [p.bundleName, Object.keys(p.packages)])).toEqual([
      ['mapping-org_ui_button', ['@org/ui/button']],
      ['mapping-org_ui_card', ['@org/ui/card']],
    ]);
  });

  // A package with several entries, as `.package()` or a hand-written object makes one.
  describe('packages of several entries', () => {
    // #213: Nx gives every entry point an exact key; the package joins them.
    it('builds each package in a bundle of its own', () => {
      const cfg = config(
        {
          '@org/lib': './libs/lib',
          '@org/lib/testing': './libs/lib/testing',
          '@shared/utils': './libs/utils',
          '@org/other': './libs/other',
        },
        { '@org/lib': mappingCfg(), '@shared/utils': mappingCfg() }
      );

      expect(plan(cfg).map(p => [p.bundleName, p.packages])).toEqual([
        [
          'mapping-org_lib',
          { '@org/lib': { '@org/lib': './libs/lib', '@org/lib/testing': './libs/lib/testing' } },
        ],
        ['mapping-shared_utils', { '@shared/utils': { '@shared/utils': './libs/utils' } }],
        ['mapping-org_other', { '@org/other': { '@org/other': './libs/other' } }],
      ]);
    });

    // The helper refuses .package('@org'); a hand-written object may group a scope.
    it("bundles a package's entries in one bundle", () => {
      const cfg = config(
        { '@org/x': './libs/x', '@org/y': './libs/y' },
        { '@org': mappingCfg({ build: 'package' }) }
      );

      expect(plan(cfg)).toEqual([
        {
          bundleName: 'mapping-org',
          chunks: true,
          packages: { '@org': { '@org/x': './libs/x', '@org/y': './libs/y' } },
        },
      ]);
    });
  });

  // `chunks` is a setting of the bundle, so the packages built in one must agree.
  describe('chunks', () => {
    const chunksOf = (cfg: NormalizedFederationConfig) =>
      planMappingBundles(cfg).map(p => [p.bundleName, p.chunks]);

    it("takes its package's chunks, else the global", () => {
      const cfg = config(
        { '@org/a': './libs/a', '@org/b': './libs/b' },
        { '@org/a': mappingCfg({ chunks: false }) }
      );

      expect(chunksOf(cfg)).toEqual([
        ['mapping-org_a', false],
        ['mapping-org_b', true],
      ]);
    });

    // A bundle name keeps only letters and digits, so two packages can spell one name.
    it('two packages spelling one bundle name share one plan', () => {
      const cfg = config(
        { '@org/ui/kit': './libs/a', '@org/ui-kit': './libs/b' },
        { '@org/ui/kit': mappingCfg(), '@org/ui-kit': mappingCfg({ chunks: false }) }
      );

      expect(plan(cfg)).toEqual([
        {
          bundleName: 'mapping-org_ui_kit',
          chunks: false,
          packages: {
            '@org/ui/kit': { '@org/ui/kit': './libs/a' },
            '@org/ui-kit': { '@org/ui-kit': './libs/b' },
          },
        },
      ]);
    });

    it('packages of one bundle that disagree on chunks throw', () => {
      const cfg = config(
        { '@org/ui/kit': './libs/a', '@org/ui-kit': './libs/b' },
        {
          '@org/ui/kit': mappingCfg({ chunks: true }),
          '@org/ui-kit': mappingCfg({ chunks: false }),
        }
      );

      expect(() => planMappingBundles(cfg)).toThrow(
        "Packages '@org/ui/kit', '@org/ui-kit' are built in one bundle, 'mapping-org_ui_kit', " +
          'but set different chunks; set the same value on all of them.'
      );
    });

    // A segment never holds '-', so no mapping bundle is the exposed one.
    it("a package named 'or-exposed' is built as mapping-or_exposed", () => {
      expect(chunksOf(config({ 'or-exposed': './libs/x' }))).toEqual([
        ['mapping-or_exposed', true],
      ]);
    });
  });

  it('plans nothing when there are no mappings', () => {
    expect(planMappingBundles(config({}))).toEqual([]);
  });
});
