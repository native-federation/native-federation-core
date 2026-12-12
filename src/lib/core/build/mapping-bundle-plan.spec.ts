import { describe, expect, it } from 'vitest';
import { planMappingBundles } from './mapping-bundle-plan.js';
import { mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';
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
    shared: {},
    chunks,
  } as unknown as NormalizedFederationConfig;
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

const bundle = (name: string) => mappingBundleOf(name);

describe('planMappingBundles', () => {
  it('gives every mapping package a bundle of its own, in declaration order', () => {
    const plans = plan(config({ '@org/a': './libs/a', '@org/b': './libs/b' }));

    expect(plans).toEqual([
      {
        bundleName: bundle('@org/a'),
        chunks: true,
        packages: { '@org/a': { '@org/a': './libs/a' } },
      },
      {
        bundleName: bundle('@org/b'),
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
      [bundle('@org/ui/button'), ['@org/ui/button']],
      [bundle('@org/ui/card'), ['@org/ui/card']],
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
          bundle('@org/lib'),
          { '@org/lib': { '@org/lib': './libs/lib', '@org/lib/testing': './libs/lib/testing' } },
        ],
        [bundle('@shared/utils'), { '@shared/utils': { '@shared/utils': './libs/utils' } }],
        [bundle('@org/other'), { '@org/other': { '@org/other': './libs/other' } }],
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
          bundleName: bundle('@org'),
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
        [bundle('@org/a'), false],
        [bundle('@org/b'), true],
      ]);
    });

    // D72: '@org/ui/kit' and '@org/ui-kit' both fold to org_ui_kit; the hash keeps them apart.
    it('builds two packages that fold alike apart, each with its own chunks', () => {
      const cfg = config(
        { '@org/ui/kit': './libs/a', '@org/ui-kit': './libs/b' },
        { '@org/ui/kit': mappingCfg(), '@org/ui-kit': mappingCfg({ chunks: false }) }
      );

      expect(chunksOf(cfg)).toEqual([
        [bundle('@org/ui/kit'), true],
        [bundle('@org/ui-kit'), false],
      ]);
      expect(bundle('@org/ui/kit')).not.toBe(bundle('@org/ui-kit'));
    });

    // A segment never holds '-', so no mapping bundle is the exposed one.
    it("a package named 'mapping-or-exposed' is built as mapping_or_exposed-<hash>", () => {
      expect(chunksOf(config({ 'mapping-or-exposed': './libs/x' }))).toEqual([
        [bundle('mapping-or-exposed'), true],
      ]);
      expect(bundle('mapping-or-exposed')).toMatch(/^mapping_or_exposed-[0-9a-f]{8}$/);
    });
  });

  // The two names fold alike and collide under 32-bit FNV-1a.
  it('throws on a bundle name clash, naming both packages', () => {
    const cfg = config({ COLlisIONfiNderabc: './libs/a', CoLlISIOnFInDerabc: './libs/b' });

    expect(() => planMappingBundles(cfg)).toThrow(
      "Packages 'COLlisIONfiNderabc', 'CoLlISIOnFInDerabc' get one bundle name, " +
        "'collisionfinderabc-c84966cb'; rename one of them."
    );
  });

  // D74: no kind word tells a mapping bundle from a shared one, so one check covers both; the
  // two names fold alike, and ['browser', shared] and ['mapping', mapped] collide.
  it("throws on a mapping that takes a shared bundle's name", () => {
    const cfg = {
      ...config({ 'a.b_c_d_e-f.g-h_i': './libs/a' }),
      platform: 'browser',
      shared: clustered({ 'A.B_c_d~e_f.g.h-i': {} }),
    } as NormalizedFederationConfig;

    expect(() => planMappingBundles(cfg)).toThrow(
      "Packages 'A.B_c_d~e_f.g.h-i', 'a.b_c_d_e-f.g-h_i' get one bundle name, " +
        "'a_b_c_d_e_f_g_h_i-b39046a8'; rename one of them."
    );
  });

  it('keeps a mapping apart from a shared package of the same name', () => {
    const cfg = {
      ...config({ '@org/a': './libs/a' }),
      platform: 'browser',
      shared: clustered({ '@org/a': {} }),
    } as NormalizedFederationConfig;

    expect(plan(cfg).map(p => p.bundleName)).toEqual([bundle('@org/a')]);
    expect(bundle('@org/a')).not.toBe(sharedBundleOf('@org/a', { build: 'package' }, 'browser'));
  });

  it('plans nothing when there are no mappings', () => {
    expect(planMappingBundles(config({}))).toEqual([]);
  });
});
