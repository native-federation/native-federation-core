import { afterEach, describe, expect, it, vi } from 'vitest';
import { readMappings, mappingPackagesOf } from './resolve-mappings.js';
import { logger } from '../utils/logger.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import type { SharedMappingsConfig } from '../domain/config/federation-config.contract.js';

afterEach(() => vi.restoreAllMocks());

const resolve = (value: unknown) => () =>
  mappingPackagesOf(value as SharedMappingsConfig | undefined);
const one = (cfg: object) => resolve({ packages: { '@org/ui': cfg } });
const ENTRIES = { entries: { '@org/ui': 'libs/ui/index.ts' } };

describe('mappingPackagesOf', () => {
  it.each([
    ['absent', undefined],
    ['{}', {}],
    ['{ packages: {} }', { packages: {} }],
  ])('shares no mapping when sharedMappings is %s, with one info line', (_, value) => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    expect(mappingPackagesOf(value as SharedMappingsConfig | undefined)).toEqual({});
    expect(info.mock.calls).toEqual([['No mapping is shared: sharedMappings lists no packages.']]);
  });

  it('passes a valid object on as written', () => {
    const packages = {
      '@org/ui': { singleton: false, ...ENTRIES, secondaries: { exclude: ['@org/ui/x'] } },
      '@app/*': { build: 'package' as const, entries: { '@app/*': 'apps/*' } },
    };

    expect(mappingPackagesOf({ packages })).toBe(packages);
  });

  describe('throws for the shape', () => {
    it.each([[[]], [['@org/ui']]])('of an array %j, naming fromTsConfig', value => {
      expect(resolve(value)).toThrow(
        "A sharedMappings array was removed in v5. Use sharedMappings: fromTsConfig('tsconfig.json', " +
          'cfg), or leave sharedMappings out to share none. See ' +
          'https://native-federation.com/docs/v5/migration#shared-mappings.'
      );
    });

    it('of a value that is no plain object', () => {
      expect(resolve(new Map())).toThrow(
        "'sharedMappings' takes { packages } or a builder such as fromTsConfig('tsconfig.json'), " +
          'and is an instance of Map.'
      );
    });

    it('of a top-level entries', () => {
      expect(resolve({ entries: {}, packages: {} })).toThrow(
        "'sharedMappings' takes only 'packages', and has 'entries'."
      );
    });

    it('of another key', () => {
      expect(resolve({ packages: {}, configs: {} })).toThrow(
        "'sharedMappings' takes only 'packages', and has 'configs'."
      );
    });

    it.each([[[]], ['x']])('of packages that are %j, not a map', packages => {
      expect(resolve({ packages })).toThrow(
        'sharedMappings.packages maps a package name to its config, and is '
      );
    });

    it('of a builder nested in packages', () => {
      expect(resolve({ packages: { get: () => ({}) } })).toThrow(
        'sharedMappings.packages holds a fromTsConfig() result, which already is { packages }. ' +
          'Write sharedMappings: fromTsConfig(...).'
      );
    });

    it('of a package value that is no plain object', () => {
      expect(resolve({ packages: { '@org/ui': [] } })).toThrow(
        "sharedMappings.packages '@org/ui' must be a plain object."
      );
    });
  });

  describe('refuses on a package', () => {
    it.each([
      ['platform', 'a mapping is built for the browser'],
      ['entryPoint', 'its files are its entries'],
      ['packageInfo', 'its files are its entries'],
      [
        'packageJson',
        "its version comes from its library's package.json, or from requiredVersion: { version }",
      ],
    ])('%s', (field, why) => {
      expect(one({ ...ENTRIES, [field]: 'x' })).toThrow(
        `Shared mapping package '@org/ui' sets ${field}, which a mapping does not take: ${why}.`
      );
    });

    it('includeSecondaries, naming secondaries', () => {
      expect(one({ ...ENTRIES, includeSecondaries: true })).toThrow(
        'includeSecondaries was removed in v5. Use secondaries: { prune, glob, include, exclude }.'
      );
    });

    it('version, naming requiredVersion', () => {
      expect(one({ ...ENTRIES, version: '1.2.3' })).toThrow(
        'version on a shared or mapping package was removed in v5. Use requiredVersion for the ' +
          'range, or requiredVersion: { version } to override the version in its package.json. ' +
          `See ${MIGRATION_GUIDE}#version.`
      );
    });

    it('another build, naming the three it takes', () => {
      expect(one({ ...ENTRIES, build: 'separate' })).toThrow(
        "Shared mapping package '@org/ui' sets build: 'separate'; a mapping takes 'package' (the " +
          `default), 'pool' or 'all'. See ${MIGRATION_GUIDE}#build.`
      );
    });

    it.each([undefined, ''])("build: 'pool' with pool: %j", pool => {
      expect(one({ ...ENTRIES, build: 'pool', pool })).toThrow(
        "Shared mapping package '@org/ui' sets build: 'pool' without a pool. Add pool: '<name>' to " +
          'build it with the other mappings of that pool, or leave build out.'
      );
    });

    it.each([{ build: 'package' }, { build: 'all' }, { build: 'pool', pool: 'p' }, { pool: 'p' }])(
      'not %j',
      cfg => {
        expect(one({ ...ENTRIES, ...cfg })).not.toThrow();
      }
    );
  });

  describe('entries', () => {
    const MISSING =
      "Shared mapping package '@org/ui' takes entries: { '<specifier>': '<path relative to the " +
      "workspace root>' }, at least one.";

    // `{ packages: { '@org/ui': { singleton: true } } }` would otherwise share nothing.
    it.each([
      ['missing', {}],
      ['empty', { entries: {} }],
      ['not strings', { entries: { '@org/ui': 1 } }],
      ['an array', { entries: ['@org/ui'] }],
    ])('throws when %s', (_, cfg) => {
      expect(one(cfg)).toThrow(MISSING);
    });

    it.each([
      ['@org/*/*', 'libs/*/*'],
      ['@org/*', 'libs/*/*'],
      ['@org/ui', 'libs/*'],
    ])('throws for %s -> %s', (key, target) => {
      expect(one({ entries: { [key]: target } })).toThrow(
        `Shared mapping package '@org/ui' maps '${key}' to '${target}'. A key takes at most one ` +
          "'*', and its path takes one only where the key has one."
      );
    });

    it('takes @org/* -> libs/*/index.ts', () => {
      expect(one({ entries: { '@org/*': 'libs/*/index.ts' } })).not.toThrow();
    });

    // TypeScript sends every '@org/<x>' to the one file, and 4.x published the literal '@org/*'.
    it('throws for a * key whose path has no *, naming an exact key', () => {
      expect(one({ entries: { '@org/*': 'libs/all.ts' } })).toThrow(
        "Shared mapping package '@org/ui' maps the pattern '@org/*' to one file, 'libs/all.ts', " +
          "for every name it matches. Give the file a key without '*', or leave the pattern out " +
          "with fromTsConfig(...).skip(['@org/*'])."
      );
    });

    it('throws for one entry key in two packages, naming both', () => {
      expect(
        resolve({
          packages: {
            '@org/ui': { entries: { '@org/ui/x': 'a.ts' } },
            '@org/ui/x': { entries: { '@org/ui/x': 'b.ts' } },
          },
        })
      ).toThrow(
        "Shared mapping packages '@org/ui' and '@org/ui/x' both list the entry '@org/ui/x'; list " +
          'it in one.'
      );
    });
  });

  describe('secondaries', () => {
    it('throws for an unknown key', () => {
      expect(one({ ...ENTRIES, secondaries: { keepAll: true } })).toThrow(
        'Package \'@org/ui\' sets secondaries: {"keepAll":true}; it takes ' +
          '{ prune, glob, include, exclude }'
      );
    });

    it.each([['include'], ['exclude']])("throws for '.' in %s, naming full names", field => {
      expect(one({ ...ENTRIES, secondaries: { [field]: ['.'] } })).toThrow(
        `Package '@org/ui' sets secondaries: {"${field}":["."]}; it takes { prune, glob, include, ` +
          'exclude }, with prune and glob as booleans and include and exclude as arrays of full names'
      );
    });
  });
});

describe('readMappings', () => {
  const ctx = { workspaceRoot: '/ws' };

  it('passes an object and an absent field on as they are', async () => {
    const value = { packages: {} };
    expect(await readMappings(value, ctx)).toBe(value);
    expect(await readMappings(undefined, ctx)).toBeUndefined();
  });

  it("awaits a builder's get() with the context", async () => {
    const get = vi.fn(async () => ({ packages: {} }));
    expect(await readMappings({ get }, ctx)).toEqual({ packages: {} });
    expect(get).toHaveBeenCalledWith(ctx);
  });

  it('throws for a get() that resolves to nothing', async () => {
    await expect(readMappings({ get: async () => undefined as never }, ctx)).rejects.toThrow(
      "'sharedMappings' is an instance of Object whose get() resolved to undefined; " +
        "'sharedMappings' takes { packages } or a builder such as fromTsConfig('tsconfig.json')."
    );
  });
});
