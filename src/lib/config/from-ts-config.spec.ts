import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fromTsConfig, fromTsConfigCore, mappingsFromWorkspace } from './from-ts-config.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { standInOptions } from './__test-helpers__/stand-in-analyzer.js';
import { contextFor } from './__test-helpers__/config-helpers.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { isExcluded, mappingEntryOf } from './select-mappings.js';
import type { SharedMappingsConfig } from '../domain/config/federation-config.contract.js';

const WS = path.resolve('/ws');
const TSCONFIG = path.join(WS, 'tsconfig.json');
const context = (io: MemoryIo) => contextFor(WS, standInOptions(io).analyzer);

afterEach(() => vi.restoreAllMocks());

// A tsconfig at /ws with these paths, each key one target.
const workspace = (paths: Record<string, string | string[]>, extra: object = {}): MemoryIo =>
  createMemoryIo().setFile(
    TSCONFIG,
    JSON.stringify({
      ...extra,
      compilerOptions: {
        paths: Object.fromEntries(
          Object.entries(paths).map(([key, target]) => [key, [target].flat()])
        ),
      },
    })
  );

const read = (io: MemoryIo, chain = (b: ReturnType<typeof fromTsConfigCore>) => b) =>
  chain(fromTsConfigCore(io, 'tsconfig.json')).get(context(io));

const keysOf = async (promise: Promise<SharedMappingsConfig>) =>
  Object.fromEntries(
    Object.entries((await promise).packages).map(([key, pkg]) => [key, Object.keys(pkg.entries)])
  );

// Which package a specifier publishes under, by the same lookup normalize builds.
const packageOf = async (promise: Promise<SharedMappingsConfig>, specifier: string) =>
  mappingEntryOf((await promise).packages)(specifier)?.packageName;

const UI = { '@org/ui': 'libs/ui/index.ts', '@org/ui/*': 'libs/ui/*/index.ts' };
const DATA = { '@org/data/core': 'libs/data/core.ts', '@org/data/http': 'libs/data/http.ts' };

describe('fromTsConfig', () => {
  describe('the seed', () => {
    it('is one package per paths key, its first target relative to the workspace root', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const io = workspace({ ...UI, '@app/x': ['apps/x.ts', 'apps/y.ts'] });

      expect(await read(io)).toStrictEqual({
        packages: {
          '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts' } },
          '@org/ui/*': { entries: { '@org/ui/*': 'libs/ui/*/index.ts' } },
          '@app/x': { entries: { '@app/x': 'apps/x.ts' } },
        },
      });
      expect(warn).not.toHaveBeenCalled();
    });

    it('gives every key the base', async () => {
      const io = workspace(UI);
      const result = await fromTsConfigCore(io, 'tsconfig.json', {
        singleton: false,
        secondaries: { glob: true },
      }).get(context(io));

      expect(result.packages['@org/ui/*']).toStrictEqual({
        singleton: false,
        secondaries: { glob: true },
        entries: { '@org/ui/*': 'libs/ui/*/index.ts' },
      });
    });

    it('skips a key with no target', async () => {
      const io = workspace({ '@empty': [], '@a': 'a.ts' });

      expect(await keysOf(read(io))).toEqual({ '@a': ['@a'] });
    });

    it('warns once for a file with no paths, and shares nothing', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const io = createMemoryIo().setFile(TSCONFIG, '{}');

      expect(await read(io)).toStrictEqual({ packages: {} });
      expect(warn.mock.calls).toEqual([
        [`${TSCONFIG} has no paths, so fromTsConfig('tsconfig.json') shares no mapping.`],
      ]);
    });

    it('throws for a file that does not exist, naming it', async () => {
      await expect(read(createMemoryIo())).rejects.toThrow(
        `fromTsConfig('tsconfig.json') reads ${TSCONFIG}, which does not exist; name the ` +
          `tsconfig relative to the workspace root (${WS}).`
      );
    });

    it('reads the file again on every get()', async () => {
      const io = workspace({ '@a': 'a.ts' });
      const builder = fromTsConfigCore(io, 'tsconfig.json');
      expect(await keysOf(builder.get(context(io)))).toEqual({ '@a': ['@a'] });

      io.setFile(TSCONFIG, JSON.stringify({ compilerOptions: { paths: { '@b': ['b.ts'] } } }));

      expect(await keysOf(builder.get(context(io)))).toEqual({ '@b': ['@b'] });
    });

    // Normalize hashes the object and passes it through JSON for a written config.
    it('returns plain data, equal to its JSON round trip', async () => {
      const result = await read(workspace({ ...UI, ...DATA }), b =>
        b
          .package('@org/data', {
            requiredVersion: { version: '3.0.0' },
            secondaries: { include: ['@org/data/core'] },
          })
          .patch(['@org/ui'], { secondaries: { exclude: ['@org/ui/x'] } })
      );

      expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
    });
  });

  describe('.package()', () => {
    it('moves every entry at or under its name into one package, appended', async () => {
      const io = workspace({ ...DATA, '@app': 'app.ts' });
      const result = await fromTsConfigCore(io, 'tsconfig.json', { singleton: false })
        .package('@org/data', { requiredVersion: { version: '3.0.0' } })
        .get(context(io));

      expect(result).toStrictEqual({
        packages: {
          '@app': { singleton: false, entries: { '@app': 'app.ts' } },
          '@org/data': {
            singleton: false,
            requiredVersion: { version: '3.0.0' },
            entries: DATA,
          },
        },
      });
    });

    it('takes @org/ui and @org/ui/*, never @org/* or @org/ui*', async () => {
      const io = workspace({ ...UI, '@org/*': 'libs/*', '@org/ui-kit/*': 'libs/kit/*' });

      expect(await keysOf(read(io, b => b.package('@org/ui')))).toEqual({
        '@org/*': ['@org/*'],
        '@org/ui-kit/*': ['@org/ui-kit/*'],
        '@org/ui': ['@org/ui', '@org/ui/*'],
      });
    });

    it('takes an inner package written before it in', async () => {
      const io = workspace({ '@org/ui/a': 'a.ts', '@org/ui/forms/b': 'b.ts' });

      expect(await keysOf(read(io, b => b.package('@org/ui/forms').package('@org/ui')))).toEqual({
        '@org/ui': ['@org/ui/a', '@org/ui/forms/b'],
      });
    });

    describe('the settings of its keys', () => {
      type Chain = (b: ReturnType<typeof fromTsConfigCore>) => ReturnType<typeof fromTsConfigCore>;
      const settingsOf = async (chain: Chain) => {
        const { entries: _, ...settings } = (await read(workspace(UI), chain)).packages['@org/ui']!;
        return settings;
      };
      const exclude = (...names: string[]) => ({ secondaries: { exclude: names } });

      it.each<[string, Chain, object]>([
        [
          'an earlier .patch of all of them, its cfg on top',
          b =>
            b
              .patch(['@org'], { singleton: false, ...exclude('@org/ui/x') })
              .package('@org/ui', { chunks: false, ...exclude('@org/ui/y') }),
          { singleton: false, chunks: false, ...exclude('@org/ui/x', '@org/ui/y') },
        ],
        [
          'the same settings, patched in another order',
          b =>
            b
              .patch(['@org/ui/*'], { singleton: false })
              .patch(['@org/ui'], { chunks: false })
              .patch(['@org/ui'], { singleton: false })
              .package('@org/ui'),
          { singleton: false, chunks: false },
        ],
        [
          'its cfg where they differ',
          b => b.patch(['@org/ui/*'], { singleton: false }).package('@org/ui', { singleton: true }),
          { singleton: true },
        ],
        [
          'an earlier .package() of the same name',
          b => b.package('@org/ui', { chunks: false }).package('@org/ui', { singleton: false }),
          { chunks: false, singleton: false },
        ],
      ])('keeps %s', async (_, chain, expected) => {
        expect(await settingsOf(chain)).toStrictEqual(expected);
      });

      it.each([
        [{ singleton: true }],
        [{ strictVersion: true }],
        [{ requiredVersion: 'auto' }],
        [{ build: 'package' as const }],
        [{ chunks: true }],
        [{ preload: false }],
        [{ shareScope: '' }],
        [{ secondaries: {} }],
        [{ secondaries: { prune: true } }],
        [{ secondaries: { glob: false } }],
        [{ secondaries: { include: [], exclude: [] } }],
      ])('takes %j on one key for the default it is', async cfg => {
        await expect(
          settingsOf(b => b.patch(['@org/ui/*'], cfg).package('@org/ui'))
        ).resolves.toBeDefined();
      });

      // An invalid value must not pass for the default and be lost.
      it('throws for secondaries that are no object on one key', async () => {
        const cfg = { secondaries: false as unknown as object };
        await expect(
          settingsOf(b => b.patch(['@org/ui/*'], cfg).package('@org/ui'))
        ).rejects.toThrow("'@org/ui' sets secondaries: false; it takes");
      });

      it.each<[string, Chain]>([
        ['one key was patched', b => b.patch(['@org/ui/*'], { singleton: false })],
        // Lists merge, so a cfg cannot take an exclude back.
        ['a list differs', b => b.patch(['@org/ui/*'], exclude('@org/ui/x'))],
      ])('throws when %s and its cfg does not settle it', async (_, chain) => {
        await expect(
          settingsOf(b => chain(b).package('@org/ui', exclude('@org/ui/y')))
        ).rejects.toThrow(
          "fromTsConfig(...).package('@org/ui') groups paths keys whose settings differ. Set them " +
            "in its cfg, or in a .patch(['@org/ui'], cfg) written after it, instead of on the keys."
        );
      });
    });

    it('makes no package when an earlier call removed all its keys', async () => {
      const io = workspace({ ...UI, '@app': 'app.ts' });

      expect(await keysOf(read(io, b => b.skip(['@org/ui']).package('@org/ui')))).toEqual({
        '@app': ['@app'],
      });
    });

    it('throws around an inner package with a cfg of its own', async () => {
      const io = workspace({ '@org/ui/a': 'a.ts', '@org/ui/forms/b': 'b.ts' });

      await expect(
        read(io, b => b.package('@org/ui/forms', { chunks: false }).package('@org/ui'))
      ).rejects.toThrow(
        "fromTsConfig(...).package('@org/ui') groups paths keys whose settings differ"
      );
    });

    // The outer package's include names an entry of its own, which the inner one cannot resolve.
    it.each<[string, Record<string, string>]>([
      ['some entries', { '@org/ui/a': 'a.ts' }],
      ['no entry', {}],
    ])(
      'carves an inner package out without the secondaries and version of the outer one, which keeps %s',
      async (_, others) => {
        const io = workspace({ ...others, '@org/ui/forms/b': 'b.ts' });
        const base = {
          requiredVersion: { range: '^' as const },
          secondaries: { exclude: ['*/testing'] },
        };
        const { packages } = await fromTsConfigCore(io, 'tsconfig.json', base)
          .patch(['@org'], { singleton: false })
          .package('@org/ui', {
            preload: true,
            requiredVersion: { version: '1.0.0' },
            secondaries: { include: ['@org/ui/a'] },
          })
          .package('@org/ui/forms', { chunks: false })
          .get(context(io));

        expect(packages['@org/ui/forms']).toStrictEqual({
          ...base,
          singleton: false,
          preload: true,
          chunks: false,
          entries: { '@org/ui/forms/b': 'b.ts' },
        });
        expect(packages['@org/ui']?.entries ?? {}).toStrictEqual(others);
      }
    );

    it('leaves a carved-out package without secondaries and version when the base has none', async () => {
      const io = workspace({ '@org/ui/a': 'a.ts', '@org/ui/forms/b': 'b.ts' });
      const outer = {
        requiredVersion: { version: '1.0.0' },
        secondaries: { include: ['@org/ui/a'] },
      };

      expect(
        await read(io, b => b.package('@org/ui', outer).package('@org/ui/forms'))
      ).toStrictEqual({
        packages: {
          '@org/ui': { ...outer, entries: { '@org/ui/a': 'a.ts' } },
          '@org/ui/forms': { entries: { '@org/ui/forms/b': 'b.ts' } },
        },
      });
    });

    it.each([['@org'], ['@org/'], ['@org/lib/'], ['@org/lib/*'], ['@org//lib'], ['']])(
      'refuses %j, which names no package',
      name => {
        expect(() => fromTsConfig('tsconfig.json').package(name)).toThrow(
          `fromTsConfig(...).package('${name}') does not name a package`
        );
      }
    );

    it('says that .package() does not group libraries by their scope', () => {
      expect(() => fromTsConfig('tsconfig.json').package('@org')).toThrow(
        /'@org'.*not libraries that only share a scope/
      );
    });

    it.each([['@org/lib'], ['@org/lib/testing'], ['lib'], ['libs/ui'], ['~app/utils']])(
      'takes %s',
      name => {
        expect(() => fromTsConfig('tsconfig.json').package(name)).not.toThrow();
      }
    );

    // One rule for every name a call takes.
    it('throws as a typo when it covers no paths key', async () => {
      await expect(read(workspace(UI), b => b.package('@org/data'))).rejects.toThrow(
        `fromTsConfig('tsconfig.json').package() names '@org/data', which no paths key in ` +
          `${TSCONFIG} yields. Fix the name, or add a paths key for it; a name covers the keys under it at '/', and a '*' in it is literal.`
      );
    });

    // Limit (mapping-packages.md): beside a catch-all with no @org/ui/* key, each @org/ui/<x>
    // stays its own package through @org/*.
    it('moves only @org/ui beside a catch-all', async () => {
      const result = read(workspace({ '@org/ui': 'libs/ui/index.ts', '@org/*': 'libs/*' }), b =>
        b.package('@org/ui')
      );

      expect(await keysOf(result)).toEqual({ '@org/*': ['@org/*'], '@org/ui': ['@org/ui'] });
      expect(await packageOf(result, '@org/ui/x')).toBe('@org/ui/x');
    });
  });

  describe('.only(), .skip() and .patch() take package keys', () => {
    it('cover the key equal to a name and the keys under it at a /', async () => {
      const io = workspace({ ...UI, '@org/uikit': 'kit.ts' });

      expect(await keysOf(read(io, b => b.only(['@org/ui'])))).toEqual({
        '@org/ui': ['@org/ui'],
        '@org/ui/*': ['@org/ui/*'],
      });
      expect(await keysOf(read(io, b => b.skip(['@org/ui'])))).toEqual({
        '@org/uikit': ['@org/uikit'],
      });
    });

    it('narrow over two .only calls', async () => {
      const io = workspace({ '@a': 'a.ts', '@b': 'b.ts' });

      expect(await keysOf(read(io, b => b.only(['@a', '@b']).only(['@b'])))).toEqual({
        '@b': ['@b'],
      });
    });

    it('merge secondaries over two .patch calls, as fromPackageJson does', async () => {
      const result = await read(workspace({ '@app/*': 'apps/*' }), b =>
        b
          .patch(['@app/*'], { secondaries: { exclude: ['@app/a'] } })
          .patch(['@app/*'], { secondaries: { exclude: ['@app/b'], glob: true } })
      );

      expect(result.packages['@app/*']!.secondaries).toStrictEqual({
        exclude: ['@app/a', '@app/b'],
        glob: true,
      });
    });

    it('replace requiredVersion whole over two .patch calls, as fromPackageJson does', async () => {
      const result = await read(workspace({ '@app/*': 'apps/*' }), b =>
        b
          .patch(['@app/*'], { requiredVersion: { version: '2.0.0', range: '^' } })
          .patch(['@app/*'], { requiredVersion: { floor: false } })
      );

      expect(result.packages['@app/*']!.requiredVersion).toStrictEqual({ floor: false });
    });

    it('bring nothing back with a .package after an .only', async () => {
      const io = workspace({ '@org/ui/a': 'a.ts', '@org/ui/b': 'b.ts', '@org/ui/*': 'ui/*' });

      expect(await keysOf(read(io, b => b.only(['@org/ui/a']).package('@org/ui')))).toEqual({
        '@org/ui': ['@org/ui/a'],
      });
    });

    it('bring nothing back with a .package after an .only, beside a remaining * key', async () => {
      const io = workspace({ '@org/ui/a': 'a.ts', '@org/ui/b': 'b.ts', '@org/*': 'libs/*' });
      const result = read(io, b => b.only(['@org/ui/a', '@org/*']).package('@org/ui'));

      expect(await keysOf(result)).toEqual({ '@org/*': ['@org/*'], '@org/ui': ['@org/ui/a'] });
    });

    // Names are keys: a `*` in a name is literal text.
    it('take a * in a name literally: .skip removes only a key spelled so', async () => {
      const io = workspace({ '@org/a': 'a.ts', '@org/*': 'libs/*' });

      expect(await keysOf(read(io, b => b.skip(['@org/*'])))).toEqual({ '@org/a': ['@org/a'] });
    });

    it.each(['only', 'skip'] as const)(
      'throw as a typo for a * name over exact keys in .%s()',
      async verb => {
        await expect(
          read(workspace({ '@org/a': 'a.ts', '@org/b': 'b.ts' }), b => b[verb](['@org/*']))
        ).rejects.toThrow(`.${verb}() names '@org/*', which no paths key in`);
      }
    );

    // A name with a `*` is never a specifier, so no `*` entry yields it.
    it.each(['only', 'skip'] as const)(
      'throw as a typo, not inside a package, for a * name a * entry would match in .%s()',
      async verb => {
        await expect(
          read(workspace({ '@org/*': 'libs/*' }), b => b[verb](['@org/ui/*']))
        ).rejects.toThrow(`.${verb}() names '@org/ui/*', which no paths key in`);
      }
    );

    it('name the tsconfig in a typo, for .only and .patch alike', async () => {
      await expect(
        read(workspace(UI), b => b.patch(['@org/uii'], { singleton: false }))
      ).rejects.toThrow(
        `fromTsConfig('tsconfig.json').patch() names '@org/uii', which no paths key in ` +
          `${TSCONFIG} yields. Fix the name, or add a paths key for it; a name covers the keys under it at '/', and a '*' in it is literal.`
      );
    });

    it('stay silent for a .skip name without a * that no key matches', async () => {
      expect(await keysOf(read(workspace({ '@a': 'a.ts' }), b => b.skip(['@nope'])))).toEqual({
        '@a': ['@a'],
      });
    });

    // Checked against the paths keys: a name an earlier call removed is no typo.
    it('take a name an earlier call removed without a word', async () => {
      const io = workspace({ '@a': 'a.ts', '@b': 'b.ts' });

      expect(
        await keysOf(read(io, b => b.skip(['@a']).patch(['@a'], { singleton: false })))
      ).toEqual({ '@b': ['@b'] });
    });

    it('take a name a * key yields after an earlier call removed that key', async () => {
      const io = workspace({ '@org/*': 'libs/*', '@org/a': 'a.ts' });

      expect(await keysOf(read(io, b => b.skip(['@org/*']).only(['@org/ui'])))).toEqual({});
    });
  });

  // A call takes whole packages; a name inside one points at the package's `secondaries`.
  describe('a name inside a package', () => {
    const inside = (verb: string, name: string, pkg: string) =>
      `fromTsConfig('tsconfig.json').${verb}() names '${name}', which is inside mapping package ` +
      `'${pkg}'. Give the library a paths key of its own, or name '${pkg}'. To leave it out: ` +
      `.patch(['${pkg}'], { secondaries: { exclude: ['${name}', '${name}/*'] } }).`;

    it.each([
      ['only', (b: ReturnType<typeof fromTsConfigCore>) => b.only(['@org/data/core'])],
      ['skip', (b: ReturnType<typeof fromTsConfigCore>) => b.skip(['@org/data/core'])],
      ['patch', (b: ReturnType<typeof fromTsConfigCore>) => b.patch(['@org/data/core'], {})],
    ])('throws for a member in .%s()', async (verb, call) => {
      await expect(read(workspace(DATA), b => call(b.package('@org/data')))).rejects.toThrow(
        inside(verb, '@org/data/core', '@org/data')
      );
    });

    // A member key spelled with a `*` is a member too.
    it.each([['only'], ['skip'], ['patch']] as const)(
      'throws for a * member key in .%s()',
      async verb => {
        const call = (b: ReturnType<typeof fromTsConfigCore>) =>
          verb === 'patch' ? b.patch(['@org/ui/*'], {}) : b[verb](['@org/ui/*']);
        await expect(read(workspace(UI), b => call(b.package('@org/ui')))).rejects.toThrow(
          inside(verb, '@org/ui/*', '@org/ui')
        );
      }
    );

    it.each([['only'], ['skip'], ['patch']] as const)(
      'throws for a name a * entry yields in .%s()',
      async verb => {
        const call = (b: ReturnType<typeof fromTsConfigCore>) =>
          verb === 'patch' ? b.patch(['@org/ui/table'], {}) : b[verb](['@org/ui/table']);
        await expect(read(workspace({ '@org/ui/*': 'libs/ui/*' }), call)).rejects.toThrow(
          inside(verb, '@org/ui/table', '@org/ui/*')
        );
      }
    );

    // `.package` groups keys; it cannot carve one library out of a `*` key.
    it('throws for .package() of a name a * entry yields, naming a paths key of its own', async () => {
      await expect(
        read(workspace({ '@org/*': 'libs/*' }), b => b.package('@org/data', { singleton: false }))
      ).rejects.toThrow(
        "fromTsConfig('tsconfig.json').package() names '@org/data', which the paths key '@org/*' " +
          'already makes a package of its own. .package() groups several paths keys into one ' +
          "package. To configure '@org/data' on its own, give it a paths key of its own in " +
          'tsconfig.json.'
      );
    });

    // A name covers what sits under it at a `/`, so a prefix of a member is inside too.
    it('throws for a name over members of another package', async () => {
      const io = workspace({ '@org/ui/forms/a': 'a.ts', '@org/ui/b': 'b.ts' });
      await expect(
        read(io, b => b.package('@org/ui').patch(['@org/ui/forms'], { singleton: false }))
      ).rejects.toThrow(inside('patch', '@org/ui/forms', '@org/ui'));
    });
  });

  // A Limit (mapping-packages.md): `.skip` removes a key, not what a remaining `*` entry yields.
  describe('a name a * entry still yields', () => {
    const CATCH_ALL = { '@org/ui': 'libs/ui/index.ts', '@org/*': 'libs/*' };

    it('stays a mapping after .skip, through the * entry', async () => {
      const result = read(workspace(CATCH_ALL), b => b.skip(['@org/ui']));

      expect(await keysOf(result)).toEqual({ '@org/*': ['@org/*'] });
      expect(await packageOf(result, '@org/ui')).toBe('@org/ui');
    });

    it('is left out by the exclude of the * key', async () => {
      const { packages } = await read(workspace(CATCH_ALL), b =>
        b
          .skip(['@org/ui'])
          .patch(['@org/*'], { secondaries: { exclude: ['@org/ui', '@org/ui/*'] } })
      );
      const match = mappingEntryOf(packages)('@org/ui')!;

      expect(isExcluded('@org/ui', match.package)).toBe(true);
      expect(isExcluded('@org/ui/x', match.package)).toBe(true);
      expect(isExcluded('@org/uikit', match.package)).toBe(false);
    });

    it('is a member of a .package above the * entry after .skip', async () => {
      const io = workspace({ '@org/ui/button': 'button.ts', '@org/ui/*': 'libs/ui/*' });
      const result = read(io, b => b.skip(['@org/ui/button']).package('@org/ui'));

      expect(await keysOf(result)).toEqual({ '@org/ui': ['@org/ui/*'] });
      expect(await packageOf(result, '@org/ui/button')).toBe('@org/ui');
    });

    it('stays a mapping when .only keeps only the * key', async () => {
      const io = workspace({ '@org/ui/button': 'button.ts', '@org/ui/*': 'libs/ui/*' });
      const result = read(io, b => b.only(['@org/ui/*']));

      expect(await keysOf(result)).toEqual({ '@org/ui/*': ['@org/ui/*'] });
      expect(await packageOf(result, '@org/ui/button')).toBe('@org/ui/button');
    });
  });

  describe('throws at the call', () => {
    it.each([
      [
        'the base',
        () => fromTsConfig('tsconfig.json', { entries: {} } as never),
        'The fromTsConfig() cfg',
      ],
      [
        '.patch()',
        () => fromTsConfig('tsconfig.json').patch(['@a'], { entries: {} } as never),
        '.patch()',
      ],
      [
        '.package()',
        () => fromTsConfig('tsconfig.json').package('@a/b', { entries: {} } as never),
        '.package()',
      ],
    ])('for entries in %s', (_, call, where) => {
      expect(call).toThrow(
        `${where} sets entries, which fromTsConfig() reads from the tsconfig paths. To list them ` +
          'yourself, write sharedMappings: { packages } by hand.'
      );
    });

    it('for a cfg as the first argument', () => {
      expect(() => fromTsConfig({ singleton: true } as never)).toThrow(
        'fromTsConfig() takes the tsconfig file first, relative to the workspace root, such as ' +
          "fromTsConfig('tsconfig.json', cfg)."
      );
    });

    it('for .filter(), naming .only()', () => {
      const builder = fromTsConfig('tsconfig.json') as unknown as { filter(n: string[]): unknown };
      expect(() => builder.filter(['@a'])).toThrow(
        "mappingsFromWorkspace().filter() was removed in v5. Use fromTsConfig('tsconfig.json').only([...])."
      );
    });

    it('for a RegExp in .skip()', () => {
      expect(() => fromTsConfig('tsconfig.json').skip([/x/] as never)).toThrow(
        'A RegExp or function in .skip() was removed in v5.'
      );
    });

    it('for mappingsFromWorkspace(), naming fromTsConfig', () => {
      expect(() => mappingsFromWorkspace()).toThrow(
        "mappingsFromWorkspace() was removed in v5. Use fromTsConfig('tsconfig.json', cfg)."
      );
    });
  });

  it('takes { workspaceRoot } in get(), else throws naming it', async () => {
    const builder = fromTsConfigCore(workspace(UI), 'tsconfig.json');

    await expect((builder.get as () => Promise<unknown>)()).rejects.toThrow(
      'fromTsConfig(...).get() takes { workspaceRoot }. In a federation config, leave .get() out; ' +
        'core calls it.'
    );
  });

  it('takes { readAliases } in get(), else throws naming it', async () => {
    const builder = fromTsConfigCore(workspace(UI), 'tsconfig.json');

    await expect(builder.get({ workspaceRoot: WS })).rejects.toThrow(
      "fromTsConfig('tsconfig.json').get() needs readAliases, which core passes to get(); hand its " +
        'whole context on.'
    );
  });

  it('keeps two chains from one base apart', async () => {
    const io = workspace({ '@a': 'a.ts', '@b': 'b.ts' });
    const base = fromTsConfigCore(io, 'tsconfig.json');
    const onlyA = base.only(['@a']);
    const onlyB = base.only(['@b']);

    expect(await keysOf(onlyA.get(context(io)))).toEqual({ '@a': ['@a'] });
    expect(await keysOf(onlyB.get(context(io)))).toEqual({ '@b': ['@b'] });
  });

  // The exported helper reads the real disk; every other row reads the memory io.
  it('reads a real tsconfig', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-from-ts-config-')));
    try {
      fs.writeFileSync(
        path.join(root, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { paths: { '@org/ui': ['libs/ui/index.ts'] } } })
      );

      const { analyzer } = standInOptions(nodeIo);
      const result = await fromTsConfig('tsconfig.json').get(contextFor(root, analyzer));

      expect(result).toStrictEqual({
        packages: { '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts' } } },
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
