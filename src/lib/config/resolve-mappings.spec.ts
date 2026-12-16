import { afterEach, describe, expect, it, vi } from 'vitest';
import { readMappings, mappingPackagesOf } from './resolve-mappings.js';
import { logger } from '../utils/logger.js';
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
      ['packageJson', "its version comes from its library's package.json, or from version"],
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

    const bundleError = (names: string[], cfg: object) => {
      const packages = Object.fromEntries(
        names.map((name, i) => [name, { entries: { [name]: 'index.ts' }, ...(i === 0 && cfg) }])
      );
      try {
        mappingPackagesOf({ packages });
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('did not throw');
    };

    it.each([
      [{ build: 'separate' }, "build: 'separate'"],
      [{ build: 'pool' }, "build: 'pool'"],
      [{ pool: 'ui' }, 'pool'],
      [{ build: 'pool', pool: 'ui' }, "build: 'pool' and pool"],
    ])('%j, naming the package and the setting', (cfg, setting) => {
      const message = bundleError(['@org/a', '@org/b'], cfg);

      expect(message).toContain(`'@org/a' sets ${setting},`);
      expect(message).toMatch(/bundle of its own.*Leave (it|both) out/);
      // Two libraries that only share a scope: .package() cannot group them.
      expect(message).not.toContain('.package(');
    });

    it.each([
      ['@org/ui/a', '@org/ui/b', '@org/ui'],
      ['@org/ui', '@org/ui/*', '@org/ui'],
      ['libs/a', 'libs/b', 'libs'],
    ])('a pool on %s beside %s, suggesting .package()', (name, sibling, library) => {
      for (const cfg of [{ build: 'pool' }, { pool: 'ui' }]) {
        expect(bundleError([name, sibling], cfg)).toContain(`.package('${library}')`);
      }
      expect(bundleError([name, sibling], { build: 'separate' })).not.toContain('.package(');
    });

    it.each([
      ['@app', '@app/*'],
      ['@shared', '@shared/utils'],
      ['@org/*', '@org/*/testing'],
      ['*', '*/x'],
    ])('a pool on %s beside %s, without a .package() that would throw', (name, sibling) => {
      expect(bundleError([name, sibling], { pool: 'ui' })).not.toContain('.package(');
    });

    it('a pool on a package key its entries do not match, without .package()', () => {
      const packages = {
        'libs/a': { pool: 'ui', entries: { '@org/a': 'a.ts' } },
        'libs/b': { entries: { '@org/b': 'b.ts' } },
      };

      expect(resolve({ packages })).toThrow(/Leave it out\. See/);
    });

    it('a pool beside a package without entries', () => {
      const packages = { '@org/ui': { pool: 'ui', ...ENTRIES }, '@org/ui/b': {} };

      expect(resolve({ packages })).toThrow(/Leave it out\. See/);
    });

    it("accepts build: 'package'", () => {
      expect(one({ ...ENTRIES, build: 'package' })).not.toThrow();
    });
  });

  describe('entries', () => {
    const MISSING =
      "Shared mapping package '@org/ui' takes entries: { '<specifier>': '<path relative to the " +
      "workspace root>' }, at least one.";

    // A next.2 `{ packages: { '@org/ui': { singleton: true } } }` would otherwise share nothing.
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

    // D59: TypeScript sends every '@org/<x>' to the one file, and 4.x published the literal '@org/*'.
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
        'Shared package \'@org/ui\' sets secondaries: {"keepAll":true}; it takes ' +
          '{ prune, glob, include, exclude }'
      );
    });

    it.each([['include'], ['exclude']])(
      "throws for '.' in %s, naming the full-name form",
      field => {
        expect(one({ ...ENTRIES, secondaries: { [field]: ['.'] } })).toThrow(
          "Shared mapping package '@org/ui' lists '.' in secondaries, which in sharedMappings take " +
            "full names, such as '@org/ui'."
        );
      }
    );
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
      "'sharedMappings' has a get() that resolved to undefined; 'sharedMappings' takes " +
        "{ packages } or a builder such as fromTsConfig('tsconfig.json')."
    );
  });
});
