import { describe, expect, it } from 'vitest';
import { planMappingBundles } from './mapping-bundle-plan.js';
import { EXPOSED_BUNDLE, mappingBundleOf, sharedBundleOf } from '../../utils/normalize.js';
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
  packages: FixturePackages = {}
): NormalizedFederationConfig {
  return {
    sharedMappings: mappingPackages(sharedMappings, packages),
    shared: {},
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

    it("takes its package's chunks, else splits", () => {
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
  });

  // A runtime reads the row `exposed` of remoteEntry.json as the exposed modules.
  it('gives no package or pool the name of the exposed bundle', () => {
    const pool = { build: 'pool', pool: 'exposed' } as const;
    const names = [
      mappingBundleOf('exposed'),
      mappingBundleOf('a', pool),
      sharedBundleOf('exposed', { build: 'package' }, 'browser'),
      sharedBundleOf('a', pool, 'browser'),
    ];

    expect(new Set([...names, EXPOSED_BUNDLE]).size).toBe(5);
    for (const name of names) expect(name).toMatch(/^exposed-[0-9a-f]{8}$/);
  });

  // Normalize has already given 'all' to every mapping without a `build`.
  describe('several packages in one bundle', () => {
    const LIBS = { '@org/a': './a', '@org/b': './b', '@org/c': './c', '@org/d': './d' };
    const ALL = { build: 'all' } as const;
    const pooled = (pool: string) => ({ build: 'pool', pool }) as const;
    const planned = (a: MappingCfg, b: MappingCfg, c: MappingCfg = {}, d: MappingCfg = {}) =>
      planMappingBundles(config(LIBS, { '@org/a': a, '@org/b': b, '@org/c': c, '@org/d': d }));
    const members = (...cfgs: Parameters<typeof planned>) =>
      planned(...cfgs).map(p =>
        Object.keys(p.packages)
          .map(name => name.at(-1))
          .join('')
      );

    it.each<[string, Parameters<typeof planned>, string[]]>([
      ["'all' beside a 'package'", [ALL, { build: 'package' }, ALL, ALL], ['acd', 'b']],
      ["'all' beside a pool", [ALL, pooled('p'), ALL, pooled('p')], ['ac', 'bd']],
      ['two pools', [pooled('p'), pooled('q'), pooled('p'), pooled('q')], ['ac', 'bd']],
      ['a label alone', [pooled('p'), { pool: 'p' }, pooled('p')], ['ac', 'b', 'd']],
      [
        "labels under 'all'",
        [
          { ...ALL, pool: 'p' },
          { ...ALL, pool: 'q' },
        ],
        ['ab', 'c', 'd'],
      ],
    ])('groups %s', (_, cfgs, expected) => {
      expect(members(...cfgs)).toEqual(expected);
    });

    it("throws when a pool's members differ in share scope, and builds 'all' across scopes", () => {
      expect(() => planned({ ...pooled('p'), shareScope: 'x' }, pooled('p'))).toThrow(
        "Packages '@org/a' ('x'), '@org/b' ('') are built in one bundle, 'p-2a946571', but " +
          "differ in shareScope; set one value on all of them, or build: 'package' to keep one out."
      );
      expect(members({ ...ALL, shareScope: 'x' }, ALL)).toEqual(['ab', 'c', 'd']);
    });

    // Without splitting, a library's private state exists once per entry point, so one library may
    // not turn it off for another.
    it.each([
      ["'all'", ALL, 'mappings-5d6a042e'],
      ['a pool', pooled('p'), 'p-2a946571'],
    ])('counts an unset chunks as true in %s', (_, cfg, name) => {
      const off = { ...cfg, chunks: false };
      expect(() => planned(cfg, off)).toThrow(
        `Packages '@org/a' (true), '@org/b' (false) are built in one bundle, '${name}', but ` +
          "differ in chunks; set one value on all of them, or build: 'package' to keep one out."
      );
      expect(planned(cfg, { ...cfg, chunks: true })[0]!.chunks).toBe(true);
      expect(planned(off, off)[0]!.chunks).toBe(false);
      expect(planned(cfg, { ...off, build: 'package' }).map(p => p.chunks)).toEqual([
        ...[true, false],
        ...[true, true],
      ]);
    });

    // The two labels fold alike and collide under 32-bit FNV-1a.
    it('throws on two pools with one bundle name', () => {
      expect(() => planned(pooled('pOOLcOLLiSIONlabel'), pooled('POOLcolLIsIonlaBel'))).toThrow(
        "Packages '@org/a', '@org/b' get one bundle name, 'poolcollisionlabel-1a1b4f2d'; rename " +
          'one of them.'
      );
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
