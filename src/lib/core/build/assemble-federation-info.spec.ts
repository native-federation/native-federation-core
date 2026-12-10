import { describe, expect, it } from 'vitest';
import { assembleFederationInfo } from './assemble-federation-info.js';
import { createFederationCache } from '../cache/federation-cache.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import { clustered, type FlatEntry } from '../../config/__test-helpers__/shared-packages.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

const pkg = (overrides: Partial<FlatEntry> = {}): Partial<FlatEntry> => ({
  singleton: true,
  strictVersion: true,
  requiredVersion: '^7.0.0',
  version: '7.8.1',
  ...overrides,
});

// Only the fields assembleFederationInfo reads.
function makeConfig(fields: Partial<NormalizedFederationConfig> = {}): NormalizedFederationConfig {
  return {
    name: 'mfe1',
    shared: clustered({ rxjs: pkg(), 'rxjs/operators': pkg() }),
    sharedMappings: {},
    features: {},
    ...fields,
  } as NormalizedFederationConfig;
}

function assemble(
  config: NormalizedFederationConfig,
  files: { shared?: PackageFiles; mappings?: PackageFiles },
  dev = false
) {
  const federationCache = {
    ...createFederationCache('/cache'),
    sharedEntryFiles: files.shared,
    mappingEntryFiles: files.mappings,
  };
  const fedOptions = { federationCache, dev } as unknown as NormalizedFederationOptions;
  return assembleFederationInfo(config, fedOptions, { exposes: [] });
}

const RXJS = { rxjs: { rxjs: 'rxjs.js', 'rxjs/operators': 'rxjs-operators.js' } };

describe('assembleFederationInfo', () => {
  it('makes one record per package, with every entry of it', () => {
    const info = assemble(makeConfig(), { shared: RXJS });

    expect(info.shared).toEqual([
      {
        requiredVersion: '^7.0.0',
        singleton: true,
        strictVersion: true,
        version: '7.8.1',
        packageName: 'rxjs',
        entries: { rxjs: 'rxjs.js', 'rxjs/operators': 'rxjs-operators.js' },
      },
    ]);
  });

  it('copies pool and preload from the config, and leaves them out when unset', () => {
    const config = makeConfig({
      shared: clustered({ foo: pkg({ pool: 'critical', preload: true }), bar: pkg() }),
    });

    const [foo, bar] = assemble(config, {
      shared: { foo: { foo: 'foo.js' }, bar: { bar: 'bar.js' } },
    }).shared;

    expect(foo).toMatchObject({ pool: 'critical', preload: true });
    expect(bar).not.toHaveProperty('pool');
    expect(bar).not.toHaveProperty('preload');
  });

  // T4: the scope is applied once, here, so an inherited and an explicit 'x' publish alike.
  it('gives an inherited scope the same record as an explicit one', () => {
    const files = { shared: { foo: { foo: 'foo.js' } } };
    const explicit = makeConfig({ shared: clustered({ foo: pkg({ shareScope: 'x' }) }) });
    const inherited = makeConfig({ shared: clustered({ foo: pkg() }), shareScope: 'x' });

    expect(assemble(inherited, files).shared).toEqual(assemble(explicit, files).shared);
  });

  it('keeps a scope a package sets over the inherited one', () => {
    const config = makeConfig({
      shared: clustered({ foo: pkg({ shareScope: 'own' }) }),
      shareScope: 'x',
    });

    expect(assemble(config, { shared: { foo: { foo: 'foo.js' } } }).shared[0]!.shareScope).toBe(
      'own'
    );
  });

  // T5: the config order, whatever order the bundles finished in.
  it('lists records in config order, shared packages before mappings', () => {
    const config = makeConfig({
      shared: clustered({ tslib: pkg(), rxjs: pkg(), '@angular/common': pkg() }),
      sharedMappings: mappingPackages({ '@org/a': '/ws/a.ts' }),
    });

    const info = assemble(config, {
      shared: {
        '@angular/common': { '@angular/common': 'common.js' },
        rxjs: { rxjs: 'rxjs.js' },
        tslib: { tslib: 'tslib.js' },
      },
      mappings: { '@org/a': { '@org/a': 'a.js' } },
    });

    expect(info.shared.map(r => r.packageName)).toEqual([
      'tslib',
      'rxjs',
      '@angular/common',
      '@org/a',
    ]);
  });

  it('gives a package with no built entry no record', () => {
    expect(assemble(makeConfig(), {}).shared).toEqual([]);
  });

  // Read with Object.hasOwn: an inherited `constructor` is no built entry.
  it("gives a package named 'constructor' that builds no entry no record", () => {
    // By hand: the clustering helper itself would trip over the inherited member.
    const { x } = clustered({ x: pkg() });
    const config = makeConfig({
      shared: { constructor: { ...x!, entryPoints: { constructor: {} } } },
    });

    expect(assemble(config, { shared: {} }).shared).toEqual([]);
  });

  it('gives a package with one of two entry points built a record with that one', () => {
    const info = assemble(makeConfig(), { shared: { rxjs: { rxjs: 'rxjs.js' } } });

    expect(info.shared.map(r => r.entries)).toEqual([{ rxjs: 'rxjs.js' }]);
  });

  it('takes a mapping record from its package', () => {
    const config = makeConfig({
      shared: {},
      sharedMappings: mappingPackages(
        { '@org/a': '/ws/a.ts' },
        { '@org/a': { requiredVersion: '^2.0.0', version: '2.1.0' } }
      ),
    });

    const info = assemble(config, { mappings: { '@org/a': { '@org/a': 'a.js' } } });

    expect(info.shared).toEqual([
      expect.objectContaining({
        packageName: '@org/a',
        requiredVersion: '^2.0.0',
        version: '2.1.0',
        entries: { '@org/a': 'a.js' },
      }),
    ]);
    expect(info.shared[0]).not.toHaveProperty('dev');
  });

  it("gives a dev mapping record its first built entry's source", () => {
    const config = makeConfig({
      shared: {},
      sharedMappings: mappingPackages(
        { '@org/ui/table': '/ws/ui/table.ts', '@org/ui/row': '/ws/ui/row.ts' },
        { '@org/ui': {} }
      ),
    });

    const info = assemble(
      config,
      { mappings: { '@org/ui': { '@org/ui/table': 'table.js', '@org/ui/row': 'row.js' } } },
      true
    );

    expect(info.shared[0]!.dev).toEqual({ entryPoint: '/ws/ui/table.ts' });
  });
});
