import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fromPackageJson, fromPackageJsonCore, share, shareAll } from './from-package-json.js';
import { PACKAGE_DEFAULTS } from './select-packages.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { logger } from '../utils/logger.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type {
  ConfigBuilder,
  PackageJsonDependenciesBuilder,
} from '../domain/config/config-builders.contract.js';
import type {
  DependencyConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';

afterEach(() => vi.restoreAllMocks());

const WS = path.resolve('/ws');
const ctx = { workspaceRoot: WS };
const PACKAGE_JSON = path.join(WS, 'package.json');

type Chain = (builder: PackageJsonDependenciesBuilder) => PackageJsonDependenciesBuilder;

const thrown = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('did not throw');
};

// The root package.json declares these names, each at ^1.0.0.
function declaring(names: string[], file = 'package.json'): MemoryIo {
  return createMemoryIo().setFile(
    path.join(WS, file),
    JSON.stringify({ dependencies: Object.fromEntries(names.map(name => [name, '^1.0.0'])) })
  );
}

// What 'auto' becomes for a package `declaring` declares.
const DECLARED = { declared: '^1.0.0' };

const ABC = () => declaring(['a', 'b', 'c']);

// The calls over a root package.json declaring `declared`.
const packagesOf = async (
  chain: Chain,
  declared = ['a', 'b', 'c'],
  base: Omit<DependencyConfig, 'packageJson'> = {}
) =>
  (await chain(fromPackageJsonCore(declaring(declared), 'package.json', base)).get(ctx)).packages!;

const keysOf = async (chain: Chain, declared?: string[]) =>
  Object.keys(await packagesOf(chain, declared));

describe('fromPackageJson(from, base)', () => {
  it('returns the config object from get(), with what is declared written in', async () => {
    const shared = await fromPackageJsonCore(ABC(), 'package.json', { singleton: false })
      .skip(['b'])
      .patch(['c'], { pool: 'p', secondaries: { include: ['c/x'] } })
      .override({ d: { requiredVersion: '^4.0.0', packageJson: 'vendor/d/package.json' } })
      .get(ctx);

    expect(shared).toStrictEqual({
      packages: {
        a: { ...PACKAGE_DEFAULTS, singleton: false, requiredVersion: DECLARED },
        c: {
          ...PACKAGE_DEFAULTS,
          singleton: false,
          requiredVersion: DECLARED,
          pool: 'p',
          secondaries: { include: ['c/x'] },
        },
        d: {
          ...PACKAGE_DEFAULTS,
          requiredVersion: '^4.0.0',
          packageJson: 'vendor/d/package.json',
        },
      },
      custom: {},
    });
    expect(JSON.parse(JSON.stringify(shared))).toStrictEqual(shared);
  });

  // The rest comes from the defaults table in normalize.
  it('builds per package without a base', async () => {
    const shared = await fromPackageJsonCore(declaring(['a']), 'package.json').get(ctx);

    expect(shared.packages).toStrictEqual({
      a: { ...PACKAGE_DEFAULTS, build: 'package', requiredVersion: DECLARED },
    });
  });

  it('a passed base without build builds per package', async () => {
    const shared = await fromPackageJsonCore(declaring(['a']), 'package.json', {
      singleton: false,
    }).get(ctx);

    expect(shared.packages!['a']).toMatchObject({ build: 'package', singleton: false });
  });

  it('reads several files, the first declaring one winning, and warns on a mismatch', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = declaring(['a']).setFile(
      path.join(WS, 'libs/x/package.json'),
      JSON.stringify({ dependencies: { a: '~1.2.0', b: '^2.0.0' } })
    );

    const { packages } = await fromPackageJsonCore(
      io,
      ['package.json', 'libs/x/package.json'],
      {}
    ).get(ctx);

    expect([packages!['a']?.requiredVersion, packages!['b']?.requiredVersion]).toEqual([
      DECLARED,
      { declared: '^2.0.0' },
    ]);
    expect(warn).toHaveBeenCalledWith(
      `'a' is declared as '^1.0.0' in ${PACKAGE_JSON} and as '~1.2.0' in ` +
        `${path.join(WS, 'libs/x/package.json')}; the first file that declares it wins.`
    );
  });

  it('reads a file relative to the workspace root, or an absolute one', async () => {
    const io = declaring(['a'], 'apps/shell/package.json');

    for (const from of ['apps/shell/package.json', path.join(WS, 'apps/shell/package.json')]) {
      expect(Object.keys((await fromPackageJsonCore(io, from).get(ctx)).packages!)).toEqual(['a']);
    }
  });

  it('reads the files again on every get(), so a second build sees an edit', async () => {
    const io = declaring(['a']);
    const builder = fromPackageJsonCore(io, 'package.json');

    const before = Object.keys((await builder.get(ctx)).packages!);
    io.setFile(PACKAGE_JSON, JSON.stringify({ dependencies: { a: '1', b: '1' } }));
    const after = Object.keys((await builder.get(ctx)).packages!);

    expect([before, after]).toEqual([['a'], ['a', 'b']]);
  });

  it('gives two chains from one base their own calls', async () => {
    const base = fromPackageJsonCore(ABC(), 'package.json');
    const keys = async (builder: PackageJsonDependenciesBuilder) =>
      Object.keys((await builder.get(ctx)).packages!);

    expect([await keys(base), await keys(base.only(['a'])), await keys(base.skip(['b']))]).toEqual([
      ['a', 'b', 'c'],
      ['a'],
      ['a', 'c'],
    ]);
  });

  it('merges .custom calls, the later one winning per name', async () => {
    const env = { entryPoint: 'env.js', version: '1.0.0' };
    const shared = await fromPackageJsonCore(ABC(), 'package.json')
      .custom({ env, flags: env })
      .custom({ env: { ...env, version: '2.0.0' } })
      .get(ctx);

    expect(shared.custom).toEqual({ env: { ...env, version: '2.0.0' }, flags: env });
  });

  it('get() takes the context core passes and resolves to the config object', () => {
    expectTypeOf<ConfigBuilder<SharedDependenciesConfig>['get']>().toEqualTypeOf<
      (context: { workspaceRoot: string }) => Promise<SharedDependenciesConfig>
    >();
    expectTypeOf(
      fromPackageJson('package.json').get
    ).returns.resolves.toEqualTypeOf<SharedDependenciesConfig>();
  });
});

it('reads a package.json that starts with a byte order mark', async () => {
  const io = createMemoryIo().setFile(PACKAGE_JSON, '\uFEFF{ "dependencies": { "a": "^1.0.0" } }');

  const { packages } = await fromPackageJsonCore(io, 'package.json').get(ctx);
  expect(Object.keys(packages!)).toEqual(['a']);
});

describe('what fromPackageJson() throws', () => {
  const untyped = fromPackageJson as (...args: unknown[]) => unknown;

  it.each<[string, () => unknown]>([
    ['no file', () => untyped()],
    ['a cfg first', () => untyped({})],
  ])('throws for %s, naming the v5 form', (_, run) => {
    expect(run).toThrow(
      "fromPackageJson(cfg, projectPath?) was removed in v5. Use fromPackageJson('package.json', " +
        "cfg), naming the file relative to the workspace root (a projectPath 'apps/x' is " +
        `'apps/x/package.json'). See ${MIGRATION_GUIDE}#shared.`
    );
  });

  it('throws for an empty list, which would share nothing', () => {
    expect(() => fromPackageJson([])).toThrow('fromPackageJson([]) names no package.json');
  });

  it('throws for packageJson in the base cfg or a .patch, which would place many packages', () => {
    const io = ABC();

    expect(() =>
      fromPackageJsonCore(io, 'package.json', { packageJson: 'x' } as DependencyConfig)
    ).toThrow('The fromPackageJson() cfg sets packageJson');
    expect(() =>
      fromPackageJsonCore(io, 'package.json').patch(['a'], {
        packageJson: 'x',
      } as DependencyConfig)
    ).toThrow('.patch() sets packageJson');
  });

  it('rejects a file that is not there, naming it', async () => {
    await expect(fromPackageJsonCore(ABC(), 'apps/shel/package.json').get(ctx)).rejects.toThrow(
      `Could not resolve '${path.join(WS, 'apps/shel/package.json')}'.`
    );
  });

  it('rejects a get() without the workspace root, saying core calls it', async () => {
    const builder = fromPackageJsonCore(ABC(), 'package.json');

    await expect((builder.get as () => Promise<unknown>)()).rejects.toThrow(
      'fromPackageJson(...).get() takes { workspaceRoot }. In a federation config, leave .get() ' +
        'out; core calls it.'
    );
  });
});

describe('the calls, in the order written', () => {
  it('starts from every declared name but the runtime packages', async () => {
    const runtime = [
      'es-module-shims',
      '@softarc/native-federation-orchestrator',
      '@softarc/native-federation-runtime',
      'vanilla-native-federation',
    ];

    expect(await keysOf(builder => builder, ['a', ...runtime, 'b'])).toEqual(['a', 'b']);
  });

  it('narrows with every .only', async () => {
    expect(await keysOf(builder => builder.only(['a', 'b']).only(['b', 'c']))).toEqual(['b']);
  });

  // Names are keys: a name covers itself and what sits under it at a `/`.
  it('matches a name and the keys under it', async () => {
    const declared = ['@angular/core', '@angular/common', '@angular-x/y', 'rxjs'];

    expect(await keysOf(builder => builder.only(['@angular']), declared)).toEqual([
      '@angular/core',
      '@angular/common',
    ]);
    expect(await keysOf(builder => builder.only(['rxjs']), declared)).toEqual(['rxjs']);
  });

  it('removes with .skip', async () => {
    expect(await keysOf(builder => builder.skip(['b']))).toEqual(['a', 'c']);
  });

  it('adds a name with .override, even one an earlier call removed', async () => {
    expect(await keysOf(builder => builder.skip(['a']).override({ a: {} }))).toEqual([
      'b',
      'c',
      'a',
    ]);
  });

  it('removes an overridden name with a later .skip or .only', async () => {
    expect(await keysOf(builder => builder.override({ a: {} }).skip(['a']))).toEqual(['b', 'c']);
    expect(await keysOf(builder => builder.override({ a: {} }).only(['b']))).toEqual(['b']);
  });

  it('re-adds a runtime package with .override', async () => {
    expect(
      await keysOf(builder => builder.override({ 'es-module-shims': {} }), ['a', 'es-module-shims'])
    ).toEqual(['a', 'es-module-shims']);
  });

  it('merges a .patch into the config the calls before it left', async () => {
    const packages = await packagesOf(
      builder => builder.override({ a: { singleton: false } }).patch(['a', 'b'], { pool: 'p' }),
      ['a', 'b'],
      { singleton: true }
    );

    expect(packages).toStrictEqual({
      b: { ...PACKAGE_DEFAULTS, singleton: true, pool: 'p', requiredVersion: DECLARED },
      a: { ...PACKAGE_DEFAULTS, singleton: false, pool: 'p', requiredVersion: DECLARED },
    });
  });

  it('starts an .override over, dropping what a .patch set before it', async () => {
    const packages = await packagesOf(builder =>
      builder.patch(['a'], { pool: 'p' }).override({ a: { singleton: false } })
    );

    expect(packages['a']).toStrictEqual({
      ...PACKAGE_DEFAULTS,
      singleton: false,
      requiredVersion: DECLARED,
    });
  });

  it('never lets .only or .patch add a name', async () => {
    expect(await keysOf(builder => builder.skip(['a']).only(['a', 'b']).patch(['a'], {}))).toEqual([
      'b',
    ]);
  });

  // Only `secondaries` merges deeply; an unset field is left out, so the output survives JSON.
  it('merges secondaries of two .patch calls, leaving unset fields out', async () => {
    const packages = await packagesOf(builder =>
      builder
        .patch(['a'], { secondaries: { prune: false, exclude: ['a/x'] } })
        .patch(['a'], { secondaries: { exclude: ['a/y'] } })
    );

    expect(packages['a']!.secondaries).toStrictEqual({ prune: false, exclude: ['a/x', 'a/y'] });
  });
});

describe('the declared range', () => {
  it("is what 'auto' stands for", async () => {
    const packages = await packagesOf(builder =>
      builder.override({ b: { requiredVersion: 'auto' } })
    );

    expect([packages['a']!.requiredVersion, packages['b']!.requiredVersion]).toEqual([
      DECLARED,
      DECLARED,
    ]);
  });

  // It applies to the installed version, which normalize looks up.
  it('leaves { range } alone', async () => {
    const packages = await packagesOf(builder =>
      builder
        .patch(['a'], { requiredVersion: { range: '~' } })
        .patch(['b'], { requiredVersion: { range: '~', version: '1.5.0' } })
    );

    expect(packages['a']!.requiredVersion).toStrictEqual({ range: '~' });
    expect(packages['b']!.requiredVersion).toStrictEqual({ range: '~', version: '1.5.0' });
  });

  // Normalize then takes '~' on the installed version.
  it.each(['workspace:*', 'catalog:', 'npm:real@^1.0.0', 'file:../a', 'latest', ''])(
    'hands over a declared %j semver cannot read',
    async declared => {
      const io = createMemoryIo().setFile(
        path.join(WS, 'package.json'),
        JSON.stringify({ dependencies: { a: declared } })
      );
      const shared = await fromPackageJsonCore(io, 'package.json').get(ctx);

      expect(shared.packages!['a']!.requiredVersion).toStrictEqual({ declared });
    }
  );

  it("leaves 'auto' on a placed .override nothing declares", async () => {
    const packages = await packagesOf(builder =>
      builder.override({ vendor: { packageJson: 'vendor/package.json' } })
    );

    expect(packages['vendor']!.requiredVersion).toBe('auto');
  });

  it('leaves a written range alone', async () => {
    const packages = await packagesOf(builder =>
      builder.patch(['a'], { requiredVersion: '~1.2.0' })
    );

    expect(packages['a']!.requiredVersion).toBe('~1.2.0');
  });
});

// When a call runs: against what the package.json files declare, and what the calls before it added.
describe('the name check', () => {
  const declared = ['a', 'p', '@angular/core', 'es-module-shims'];
  const run = (chain: Chain) => packagesOf(chain, declared);
  const PLACED = { v: { packageJson: 'v/package.json' } };
  const CUSTOM = { q: { entryPoint: 'q.js', version: '1.0.0' } };

  it.each<[string, Chain]>([
    ['.only()', builder => builder.only(['a', 'ghost'])],
    ['.patch()', builder => builder.patch(['ghost-*'], {})],
    ['.override()', builder => builder.override({ ghost: {} })],
  ])('rejects a name %s gives that matches no dependency', async (where, chain) => {
    await expect(run(chain)).rejects.toThrow(
      `${where} names '${where === '.patch()' ? 'ghost-*' : 'ghost'}', which the dependencies of ` +
        `${PACKAGE_JSON} do not declare and no .override with a packageJson before it adds. In ` +
        ".only, .skip and .patch, '@scope' covers every package of that scope and a '*' is literal."
    );
  });

  it('names every unknown name once', async () => {
    await expect(run(builder => builder.only(['x', 'a', 'y']))).rejects.toThrow(
      `.only() names 'x', 'y', which the dependencies of ${PACKAGE_JSON} do not declare and`
    );
  });

  it('lets .skip name what is not declared', async () => {
    await expect(run(builder => builder.skip(['ghost']))).resolves.toBeDefined();
  });

  it('throws for a RegExp in .skip()', async () => {
    const skip = [/^a$/] as unknown as string[];

    await expect(run(builder => builder.skip(skip))).rejects.toThrow(
      'A RegExp or function in .skip() was removed in v5.'
    );
  });

  it.each<[string, Chain]>([
    ['a bare scope', builder => builder.only(['@angular'])],
    ['a runtime package', builder => builder.override({ 'es-module-shims': {} })],
    [
      'a name an earlier call removed',
      builder => builder.skip(['a']).patch(['a'], {}).only(['a', 'p']),
    ],
    ['a package an earlier .override places', builder => builder.override(PLACED).only(['v'])],
    [
      'a placed package a later call removes',
      builder => builder.override(PLACED).patch(['v'], {}).skip(['v']),
    ],
    [
      'a placed package an earlier call removed',
      builder => builder.override(PLACED).skip(['v']).patch(['v'], {}).only(['a', 'v']),
    ],
  ])('accepts %s', async (_, chain) => {
    await expect(run(chain)).resolves.toBeDefined();
  });

  it.each<[string, Chain]>([
    ['.only() names', builder => builder.only(['a', 'v']).override(PLACED)],
    ['.patch() names', builder => builder.patch(['v'], {}).override(PLACED)],
  ])('rejects %s a package no call before it places', async (where, chain) => {
    await expect(run(chain)).rejects.toThrow(`${where} 'v', which the dependencies of`);
  });

  // `.custom` is no step: the calls see no custom entry.
  it.each<[string, Chain]>([
    ['.only()', builder => builder.custom(CUSTOM).only(['a', 'q'])],
    ['.patch()', builder => builder.custom(CUSTOM).patch(['q'], {})],
  ])('rejects a custom entry in %s', async (where, chain) => {
    await expect(run(chain)).rejects.toThrow(`${where} names 'q', which the dependencies of`);
  });

  it('keeps a custom entry a later .skip names', async () => {
    const builder = fromPackageJsonCore(declaring(declared), 'package.json').custom(CUSTOM);

    expect((await builder.skip(['q']).get(ctx)).custom).toEqual(CUSTOM);
  });

  // A `*` is literal text, so it matches no key but one with that name.
  it.each<[string, Chain]>([
    ['.only()', builder => builder.only(['@angular/*'])],
    ['.skip()', builder => builder.skip(['@angular/*'])],
    ['.patch()', builder => builder.patch(['@angular/*'], {})],
  ])('rejects a * name in %s as a typo', async (where, chain) => {
    await expect(run(chain)).rejects.toThrow(`${where} names '@angular/*', which the dependencies`);
  });

  it('skips a declared package with a * in its name', async () => {
    const packages = await packagesOf(builder => builder.skip(['old*name']), ['a', 'old*name']);

    expect(Object.keys(packages)).toEqual(['a']);
  });

  it('checks an .override key as a package name', async () => {
    await expect(run(builder => builder.override({ '@angular': {} }))).rejects.toThrow(
      ".override() names '@angular'"
    );
  });

  // A call names whole packages; an entry point is chosen with the package's secondaries.
  it.each<[string, (builder: PackageJsonDependenciesBuilder) => unknown, string, string]>([
    ['.only', builder => builder.only(['p/sub']), 'include', 'p/sub'],
    ['.skip', builder => builder.skip(['p/sub']), 'exclude', 'p/sub'],
    ['.patch', builder => builder.patch(['p/sub/*'], {}), 'include', 'p/sub/*'],
    ['.override', builder => builder.override({ 'p/sub': {} }), 'include', 'p/sub'],
  ])('throws at the call for a subpath in %s, naming secondaries', (call, chain, field, name) => {
    const message = thrown(() => chain(fromPackageJsonCore(declaring(declared), 'package.json')));

    expect(message).toBe(
      `A subpath in ${call}() ('${name}') was removed in v5. Use secondaries: ` +
        `{ ${field}: ['${name}'] } on 'p'. See ${MIGRATION_GUIDE}#secondaries.`
    );
  });
});

describe('removed forms', () => {
  it.each([
    ['shareAll()', () => shareAll({}), "shared: fromPackageJson('package.json', cfg)", '#shared'],
    [
      'share()',
      () => share({}),
      "shared: fromPackageJson('package.json', cfg).only([...]).override({...})",
      '#share',
    ],
    [
      'fromPackageJson().filter()',
      () =>
        (fromPackageJson('package.json') as unknown as { filter(p: string[]): unknown }).filter([
          'a',
        ]),
      "fromPackageJson('package.json').only([...])",
      '#filter',
    ],
  ])('%s throws, naming its v5 form and the migration guide', (removed, run, form, anchor) => {
    const message = thrown(run);

    expect(message).toContain(`${removed} was removed in v5`);
    expect(message).toContain(`Use ${form}.`);
    expect(message).toContain(`${MIGRATION_GUIDE}${anchor}`);
  });
});

// The exported helper reads the real disk through nodeIo.
describe('fromPackageJson on disk', () => {
  it('reads a package.json under the workspace root', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-from-package-json-')));
    try {
      fs.mkdirSync(path.join(root, 'apps/shell'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'apps/shell/package.json'),
        JSON.stringify({ dependencies: { rxjs: '~7.8.0' } })
      );

      const shared = await fromPackageJson('apps/shell/package.json', {}).get({
        workspaceRoot: root,
      });

      expect(shared.packages).toStrictEqual({
        rxjs: { ...PACKAGE_DEFAULTS, requiredVersion: { declared: '~7.8.0' } },
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
