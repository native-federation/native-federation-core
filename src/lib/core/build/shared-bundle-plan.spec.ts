import { describe, expect, it } from 'vitest';
import { planSharedBundles } from './shared-bundle-plan.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered, type FlatEntry } from '../../config/__test-helpers__/shared-packages.js';
import { sharedBundleOf } from '../../utils/normalize.js';

function ext(overrides: Partial<FlatEntry> = {}): FlatEntry {
  return {
    singleton: true,
    strictVersion: true,
    requiredVersion: '^1.0.0',
    build: 'package',
    ...overrides,
  } as FlatEntry;
}

function config(
  shared: Record<string, FlatEntry>,
  platform: 'browser' | 'node' = 'browser'
): NormalizedFederationConfig {
  return { platform, shared: clustered(shared) } as NormalizedFederationConfig;
}

const packagesOf = (plans: ReturnType<typeof planSharedBundles>) =>
  plans.map(p => [p.bundleName, Object.keys(p.packages)]);

describe('planSharedBundles', () => {
  it('builds each package in a bundle of its own', () => {
    const plans = planSharedBundles(
      config({
        a: ext({}),
        'a/sub': ext({}),
        b: ext({}),
      }),
      ['a', 'a/sub', 'b']
    );

    expect(packagesOf(plans)).toEqual([
      [sharedBundleOf('a', { build: 'package' }, 'browser'), ['a']],
      [sharedBundleOf('b', { build: 'package' }, 'browser'), ['b']],
    ]);
    expect(Object.keys(plans[0]!.packages['a']!.entryPoints)).toEqual(['a', 'a/sub']);
  });

  it("names and builds every bundle for the config's platform", () => {
    const plans = planSharedBundles(
      config({ a: ext(), libA: ext({ build: 'pool', pool: 'p1' }) }, 'node'),
      []
    );

    expect(plans.map(p => [p.bundleName, p.platform])).toEqual([
      [sharedBundleOf('a', { build: 'package' }, 'node'), 'node'],
      [sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'node'), 'node'],
    ]);
  });

  it('adding a package leaves the other plans unchanged but for the new name', () => {
    const before = planSharedBundles(config({ a: ext(), b: ext() }), ['a', 'b']);
    const after = planSharedBundles(config({ a: ext(), b: ext(), c: ext() }), ['a', 'b', 'c']);

    expect(after.slice(0, 2)).toEqual(
      before.map(plan => ({ ...plan, bareImports: [...plan.bareImports, 'c'] }))
    );
  });

  it('trims its own name and entry points from the bare imports', () => {
    const plans = planSharedBundles(config({ '@scope/lib': ext(), '@scope/lib/sub': ext() }), [
      '@scope/lib',
      '@scope/lib/sub',
      'other',
    ]);

    expect(plans[0]!.bundleName).toBe(
      sharedBundleOf('@scope/lib', { build: 'package' }, 'browser')
    );
    expect(plans[0]!.bareImports).toEqual(['other']);
  });

  // Its name is on the list then too, see getBareImports.
  it('trims its own name when its main entry is not published', () => {
    const plans = planSharedBundles(config({ 'lib/sub': ext() }), ['lib', 'lib/sub', 'other']);

    expect(plans[0]!.bareImports).toEqual(['other']);
  });

  // The list also holds mapping entry points and externals, which are never the package's own.
  it('keeps an external or a mapping under its name bare', () => {
    const plans = planSharedBundles(config({ '@scope/lib': ext() }), [
      '@scope/lib',
      '@scope/lib/host',
      '@scope/lib/mapped',
    ]);

    expect(plans[0]!.bareImports).toEqual(['@scope/lib/host', '@scope/lib/mapped']);
  });

  // Without chunks an entry point would inline its siblings, a singleton's state included.
  it('keeps its own entry points bare without chunks', () => {
    const bareImports = ['@scope/lib', '@scope/lib/sub', 'other'];
    const shared = (chunks?: boolean) => ({
      '@scope/lib': ext({ chunks }),
      '@scope/lib/sub': ext({ chunks }),
    });

    expect(planSharedBundles(config(shared(false)), bareImports)[0]!.bareImports).toEqual(
      bareImports
    );
    expect(planSharedBundles(config(shared(true)), bareImports)[0]!.bareImports).toEqual(['other']);
    expect(planSharedBundles(config(shared()), bareImports)[0]!.bareImports).toEqual(['other']);
  });

  // A custom key is a package of its own, so '@scope/lib' must not inline it.
  it('keeps another shared key under its name bare', () => {
    const plans = planSharedBundles(
      config({
        '@scope/lib': ext(),
        '@scope/lib/theme': ext({ packageName: '@scope/lib/theme' }),
      }),
      ['@scope/lib', '@scope/lib/theme']
    );

    expect(packagesOf(plans)).toEqual([
      [sharedBundleOf('@scope/lib', { build: 'package' }, 'browser'), ['@scope/lib']],
      [sharedBundleOf('@scope/lib/theme', { build: 'package' }, 'browser'), ['@scope/lib/theme']],
    ]);
    expect(plans[0]!.bareImports).toEqual(['@scope/lib/theme']);
    expect(plans[1]!.bareImports).toEqual(['@scope/lib']);
  });

  // D72: '@foo/bar' and 'foo-bar' both fold to foo_bar; the hash of the exact name keeps them apart.
  it('builds two names that fold alike in bundles of their own', () => {
    const bareImports = ['@foo/bar', 'foo-bar', 'other'];
    const plans = planSharedBundles(config({ '@foo/bar': ext(), 'foo-bar': ext() }), bareImports);

    expect(packagesOf(plans)).toEqual([
      ['foo_bar-fbd62c8b', ['@foo/bar']],
      ['foo_bar-ad1bb3c5', ['foo-bar']],
    ]);
    expect(plans[0]!.bareImports).toEqual(['foo-bar', 'other']);
    expect(plans[1]!.bareImports).toEqual(['@foo/bar', 'other']);
  });

  // D72: so they may also differ in chunks and share scope.
  it('lets two names that fold alike differ in chunks and share scope', () => {
    const plans = planSharedBundles(
      config({
        '@foo/bar': ext({ chunks: true, shareScope: 'x' }),
        'foo-bar': ext({ chunks: false, shareScope: 'y' }),
      }),
      []
    );

    expect(plans.map(p => p.chunks)).toEqual([true, false]);
  });

  // D72: the hash is case-sensitive and hex, so a case-insensitive disk keeps both folders.
  it('builds keys differing only in case apart', () => {
    const plans = planSharedBundles(config({ Foo: ext({ packageName: 'Foo' }), foo: ext() }), []);

    expect(packagesOf(plans)).toEqual([
      ['foo-a85a2f35', ['Foo']],
      ['foo-8f533a15', ['foo']],
    ]);
  });

  // The two names fold alike and collide under 32-bit FNV-1a: the only way two packages meet.
  it('throws on a bundle name clash, naming both packages', () => {
    const cfg = config({
      COlliSiOnFinDeRabc: ext({ packageName: 'COlliSiOnFinDeRabc' }),
      cOLLISionFinderaBc: ext({ packageName: 'cOLLISionFinderaBc' }),
    });

    expect(() => planSharedBundles(cfg, [])).toThrow(
      "Packages 'COlliSiOnFinDeRabc', 'cOLLISionFinderaBc' get one bundle name, " +
        "'collisionfinderabc-92053a35'; rename one of them."
    );
  });

  it('keeps a package that only shares a name prefix bare', () => {
    const plans = planSharedBundles(config({ react: ext(), 'react/jsx-runtime': ext() }), [
      'react',
      'react/jsx-runtime',
      'react-dom',
      'react-dom/client',
    ]);

    expect(plans[0]!.bareImports).toEqual(['react-dom', 'react-dom/client']);
  });

  // A wildcard is not this package's own entry point, so it stays, like 'react-dom'.
  it('keeps a wildcard that only starts with the package name', () => {
    const plans = planSharedBundles(config({ react: ext({ build: 'package' }) }), [
      'react',
      'react*',
    ]);

    expect(plans[0]!.bareImports).toEqual(['react*']);
  });

  // A custom key is a package of its own, so it is never planned as part of a package 'config'.
  it("names a build: 'package' bundle after the entry's package, not its npm prefix", () => {
    const plans = planSharedBundles(
      config({
        'config/env': ext({ packageName: 'config/env', build: 'package' }),
        'config/flags': ext({ packageName: 'config/flags', build: 'package' }),
      }),
      ['config/env', 'config/flags']
    );

    expect(packagesOf(plans)).toEqual([
      [sharedBundleOf('config/env', { build: 'package' }, 'browser'), ['config/env']],
      [sharedBundleOf('config/flags', { build: 'package' }, 'browser'), ['config/flags']],
    ]);
  });

  // core#249: unshared deps that pool members both import are split out once, not inlined per member.
  describe("build: 'pool'", () => {
    const pooled = (pool: string, overrides: Partial<FlatEntry> = {}) =>
      ext({ build: 'pool', pool, ...overrides });

    it('builds the members of one pool in one bundle', () => {
      const plans = planSharedBundles(
        config({
          libA: pooled('p1'),
          'libA/sub': pooled('p1'),
          libB: pooled('p1'),
        }),
        []
      );

      expect(packagesOf(plans)).toEqual([
        [sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser'), ['libA', 'libB']],
      ]);
    });

    it('gives each pool a bundle of its own', () => {
      const plans = planSharedBundles(config({ libA: pooled('p1'), libB: pooled('p2') }), []);

      expect(plans.map(p => p.bundleName)).toEqual([
        sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser'),
        sharedBundleOf('p2', { build: 'pool', pool: 'p2' }, 'browser'),
      ]);
    });

    // Members stay bare to each other and to their own subpaths, so a
    // member imported from elsewhere is still served through the import map.
    it('keeps the full bare import list', () => {
      const bareImports = ['libA', 'libA/sub', 'libB', 'other'];
      const plans = planSharedBundles(
        config({ libA: pooled('p1'), 'libA/sub': pooled('p1'), libB: pooled('p1') }),
        bareImports
      );

      expect(plans[0]!.bareImports).toEqual(bareImports);
    });

    it('does not collide with a package whose name starts with pool-', () => {
      const plans = planSharedBundles(
        config({ 'pool-p1': ext({ build: 'package' }), libA: pooled('p1') }),
        []
      );

      expect(plans.map(p => p.bundleName)).toEqual([
        sharedBundleOf('pool-p1', { build: 'package' }, 'browser'),
        sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser'),
      ]);
    });

    // D69: a pool is one build, so one share scope; scopes are compared as written.
    it.each([
      ['unset', 'iso'],
      ['', 'iso'],
      ['x', 'X'],
    ])('throws when pool members differ in share scope (%j, %j)', (a, b) => {
      const scoped = (scope: string) => pooled('p1', { shareScope: scope });

      expect(() =>
        planSharedBundles(
          config({ libA: a === 'unset' ? pooled('p1') : scoped(a), libB: scoped(b) }),
          []
        )
      ).toThrow(
        `Packages 'libA' ('${a === 'unset' ? '' : a}'), 'libB' ('${b}') are built in one bundle, ` +
          `'${sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser')}', but differ in ` +
          "shareScope; set one value on all of them, or build: 'package' to keep one out."
      );
    });

    // An empty scope is the default one.
    it('builds unset and an empty share scope in one pool', () => {
      const plans = planSharedBundles(
        config({ libA: pooled('p1'), libB: pooled('p1', { shareScope: '' }) }),
        []
      );

      expect(packagesOf(plans)).toEqual([
        [sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser'), ['libA', 'libB']],
      ]);
    });

    // Normalize fills an inherited scope, so it reaches the planner like an explicit one.
    it('builds members in one share scope in one bundle, without the scope in its name', () => {
      const plans = planSharedBundles(
        config({
          libA: pooled('p1', { shareScope: 'x' }),
          libB: pooled('p1', { shareScope: 'x' }),
        }),
        []
      );

      expect(packagesOf(plans)).toEqual([
        [sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser'), ['libA', 'libB']],
      ]);
    });

    // D72: the runtime compares labels as written, and so does the bundle name.
    it('builds labels that fold alike in bundles of their own', () => {
      const plans = planSharedBundles(config({ libA: pooled('a.b'), libB: pooled('a_b') }), []);

      expect(packagesOf(plans)).toEqual([
        [sharedBundleOf('a.b', { build: 'pool', pool: 'a.b' }, 'browser'), ['libA']],
        [sharedBundleOf('a_b', { build: 'pool', pool: 'a_b' }, 'browser'), ['libB']],
      ]);
    });

    // `pool` alone is runtime metadata; only build: 'pool' moves a package.
    it('builds a pooled package without build: pool in a bundle of its own', () => {
      const plans = planSharedBundles(config({ libA: ext({ pool: 'p1' }) }), []);

      expect(plans.map(p => p.bundleName)).toEqual([
        sharedBundleOf('libA', { build: 'package' }, 'browser'),
      ]);
    });

    // D71: built like any one-package bundle.
    it('a pool of one drops its own names when chunks are on', () => {
      const plans = planSharedBundles(config({ libA: pooled('p1') }), ['libA', 'libA/sub']);

      expect(plans[0]!.bareImports).toEqual(['libA/sub']);
    });

    it('a pool of one without chunks keeps the full bareImports', () => {
      const plans = planSharedBundles(config({ libA: pooled('p1', { chunks: false }) }), [
        'libA',
        'libA/sub',
      ]);

      expect(plans[0]!.bareImports).toEqual(['libA', 'libA/sub']);
    });

    it('lowercases the pool label and hashes it as written', () => {
      const plans = planSharedBundles(config({ libA: pooled('Vendor') }), []);

      expect(plans.map(p => p.bundleName)).toEqual(['vendor-ffcd0001']);
    });

    it('throws when one member turns chunks off, an unset one counting as true', () => {
      const off = pooled('p1', { chunks: false });

      expect(() => planSharedBundles(config({ libA: pooled('p1'), libB: off }), [])).toThrow(
        "Packages 'libA' (true), 'libB' (false) are built in one bundle, " +
          `'${sharedBundleOf('p1', { build: 'pool', pool: 'p1' }, 'browser')}', but differ in ` +
          "chunks; set one value on all of them, or build: 'package' to keep one out."
      );
      expect(planSharedBundles(config({ libA: off, libB: off }), [])[0]!.chunks).toBe(false);
    });
  });

  // `chunks` is a setting of the bundle; a package that leaves it out splits.
  describe('chunks', () => {
    const chunksOf = (cfg: NormalizedFederationConfig) =>
      planSharedBundles(cfg, []).map(p => [p.bundleName, p.chunks]);

    it("takes the package's chunks", () => {
      const cfg = config({ '@org/a': ext({ chunks: false }) });

      expect(chunksOf(cfg)).toEqual([
        [sharedBundleOf('@org/a', { build: 'package' }, 'browser'), false],
      ]);
    });

    it('splits when no package in the bundle sets chunks', () => {
      const cfg = config({ '@org/ui': ext() });

      expect(chunksOf(cfg)).toEqual([
        [sharedBundleOf('@org/ui', { build: 'package' }, 'browser'), true],
      ]);
    });
  });
});
