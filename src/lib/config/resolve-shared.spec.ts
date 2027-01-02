import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { readShared, resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { helpersFor, type ConfigHelpers } from './__test-helpers__/config-helpers.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { logger } from '../utils/logger.js';
import { flattened } from './__test-helpers__/shared-packages.js';
import { inferPackageFromSecondary, sharedBundleOf } from '../utils/normalize.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import type {
  DependencyConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';

const WS = path.resolve('/ws');

type Shared = FederationConfig['shared'] | ((h: ConfigHelpers) => FederationConfig['shared']);
type Config = Omit<Partial<FederationConfig>, 'shared'> & { shared?: Shared };

// The config as normalize reads it: a builder bound to the io, then its get().
const resolveShared = async (
  io: MemoryIo,
  shared: Shared,
  config: Config = {},
  externals: readonly string[] = []
) => {
  const declared = withNativeFederation({
    name: 'mfe1',
    ...config,
    shared: typeof shared === 'function' ? shared(helpersFor(io)) : shared,
  });
  return resolveSharedConfig(
    { io, repo: createPackageJsonRepository(io) },
    { ...declared, shared: await readShared(declared.shared, { workspaceRoot: WS }) },
    WS,
    externals
  );
};

const resolveAt = async (io: MemoryIo, { shared, ...config }: Config) =>
  flattened(await resolveShared(io, shared, config), createPackageJsonRepository(io));

// A config whose `shared` is what `shared.packages` takes; the root package.json declares each key's
// package. Each is installed, with the `exports` subpaths `installed` lists, each a script; null
// leaves it out.
type Declaring = Omit<Partial<FederationConfig>, 'shared'> & {
  shared?: Record<string, DependencyConfig>;
};
const resolved = (
  { shared, ...config }: Declaring,
  installed: Record<string, string[] | null> = {}
) => {
  const keys = Object.keys(shared ?? {}).map(key =>
    inferPackageFromSecondary(key.replace(/\\/g, '/'))
  );
  const io = createMemoryIo().setFile(
    path.join(WS, 'package.json'),
    JSON.stringify({ dependencies: Object.fromEntries(keys.map(key => [key, '^1.0.0'])) })
  );
  const packages = { ...Object.fromEntries(keys.map(key => [key, []])), ...installed };
  for (const [name, subpaths] of Object.entries(packages)) {
    if (!subpaths) continue;
    const exports = Object.fromEntries(
      ['.', ...subpaths].map(sub => [sub === '.' ? '.' : `./${sub}`, `./${sub}.js`])
    );
    io.setFile(
      path.join(WS, 'node_modules', name, 'package.json'),
      JSON.stringify({ name, version: '1.0.0', exports })
    );
  }
  return resolveAt(io, { ...config, ...(shared && { shared: { packages: shared } }) });
};

const AUTO = { singleton: true, strictVersion: true, requiredVersion: 'auto' } as const;

function workspace(files: Record<string, unknown>): MemoryIo {
  const io = createMemoryIo();
  for (const [file, content] of Object.entries(files)) {
    io.setFile(path.join(WS, file), JSON.stringify(content));
  }
  return io;
}

afterEach(() => vi.restoreAllMocks());

describe('the shape of shared', () => {
  it.each([[{}], [{ packages: {} }], [{ custom: {} }], [{ packages: {}, custom: {} }]])(
    'accepts %j and shares nothing',
    async shared => {
      expect(await resolveAt(createMemoryIo(), { shared })).toEqual({});
    }
  );

  it('throws for a package map directly in shared, naming the v5 form and the guide', async () => {
    const run = resolveAt(createMemoryIo(), {
      shared: { rxjs: {} } as unknown as SharedDependenciesConfig,
    });

    await expect(run).rejects.toThrow(
      "'shared' takes only 'packages' and 'custom', and has 'rxjs'. A package map directly in " +
        "'shared' was removed in v5. Use shared: fromPackageJson('package.json', cfg), or move " +
        `the map into shared.packages. See ${MIGRATION_GUIDE}#shared.`
    );
  });

  // What a config passed in place of the object or the builder; read as normalize gets it, after its
  // get() step, which leaves anything without a `get` function as it is. A Promise throws earlier,
  // in withNativeFederation (with-native-federation.spec.ts).
  const resolveAsIs = (io: MemoryIo, shared: unknown) =>
    resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      { ...withNativeFederation({ name: 'mfe1' }), shared: shared as SharedDependenciesConfig },
      WS,
      []
    );

  it.each([
    ['an array', [], 'an array'],
    ['a string', 'package.json', 'a string'],
    ['a number', 1, 'a number'],
    ['a class instance', new Date(0), 'an instance of Date'],
    ['a Promise that reached it', Promise.resolve({}), 'an instance of Promise'],
  ])('throws for %s, naming both forms it takes', (_, shared, kind) => {
    expect(() => resolveAsIs(createMemoryIo(), shared)).toThrow(
      "'shared' takes { packages, custom } or a builder such as fromPackageJson('package.json'), " +
        `and is ${kind}.`
    );
  });

  it.each([
    ['packages', new Map([['rxjs', {}]]), 'a package name to its config', 'an instance of Map'],
    ['packages', ['rxjs'], 'a package name to its config', 'an array'],
    ['custom', new Map(), 'a name to { entryPoint, version }', 'an instance of Map'],
    ['custom', Promise.resolve({}), 'a name to { entryPoint, version }', 'an instance of Promise'],
  ])('throws for shared.%s as %s', (field, value, maps, kind) => {
    expect(() => resolveAsIs(createMemoryIo(), { [field]: value })).toThrow(
      `shared.${field} maps ${maps}, and is ${kind}.`
    );
  });

  // fromPackageJson() already returns { packages, custom }.
  it('throws for the builder nested in packages, naming shared: fromPackageJson(...)', async () => {
    await expect(
      resolveAt(workspace({ 'package.json': {} }), {
        shared: h =>
          ({ packages: h.fromPackageJson('package.json') }) as unknown as SharedDependenciesConfig,
      })
    ).rejects.toThrow('Write shared: fromPackageJson(...).');
  });

  // Checked before any lookup.
  it.each([
    ['an array', []],
    ['a string', '^7.0.0'],
    ['null', null],
  ])('throws for %s in packages, naming the key', async (_, value) => {
    await expect(
      resolveAt(createMemoryIo(), {
        shared: { packages: { rxjs: value } } as unknown as SharedDependenciesConfig,
      })
    ).rejects.toThrow("shared.packages 'rxjs' must be a plain object.");
  });
});

describe('a fromPackageJson() chain', () => {
  // The externals-win warning names the cause; "selects no package" would point at the calls.
  it('warns only that externals win when they cover every declared package', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = await resolveShared(createMemoryIo(), { packages: { rxjs: {} } }, {}, ['rxjs']);

    expect(result).toEqual({});
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("matches the external 'rxjs'"));
  });

  it('without shared, shares nothing, with an info line', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const io = workspace({ 'package.json': { dependencies: { a: '^1.0.0' } } });

    expect(await resolveAt(io, {})).toEqual({});
    expect(info).toHaveBeenCalledWith('Nothing is shared: the config has no shared.');
  });

  it.each<[string, Shared]>([
    ['{}', {}],
    [
      'a chain that selects nothing',
      h => h.fromPackageJson('package.json').only(['a']).only(['b']),
    ],
  ])('warns once when %s shares nothing', async (_, shared) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = workspace({ 'package.json': { dependencies: { a: '1', b: '1' } } });

    expect(await resolveAt(io, { shared })).toEqual({});
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      'shared selects no package, so nothing is shared. Check its .only() and .skip() calls, or ' +
        'leave shared out.'
    );
  });

  it('does not warn when only custom entries are shared', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const custom = { env: { entryPoint: 'vendor/env.js', version: '1.0.0' } };

    expect(await resolveAt(createMemoryIo(), { shared: { custom } })).toHaveProperty('env');
    expect(warn).not.toHaveBeenCalled();
  });

  it('builds every dependency per package without a base config', async () => {
    const io = workspace({
      'package.json': { dependencies: { a: '^1.0.0' } },
      'node_modules/a/package.json': { version: '1.0.0' },
    });

    const shared = await resolveAt(io, { shared: h => h.fromPackageJson('package.json') });

    expect(shared['a']).toMatchObject({
      singleton: true,
      strictVersion: true,
      requiredVersion: '^1.0.0',
      build: 'package',
    });
  });

  it('selects with only()', async () => {
    const io = workspace({
      'package.json': { dependencies: { a: '1', b: '1', '@o/c': '1' } },
      'node_modules/a/package.json': { version: '1.0.0' },
      'node_modules/@o/c/package.json': { version: '1.0.0' },
    });

    const shared = await resolveAt(io, {
      shared: h => h.fromPackageJson('package.json', AUTO).only(['a', '@o']),
    });

    expect(Object.keys(shared)).toEqual(['a', '@o/c']);
  });

  // A typo in the file would otherwise share nothing, and the remote bundle its own copies.
  it('throws for a file that is not there, naming it', async () => {
    const io = workspace({ 'package.json': { dependencies: { a: '^1.0.0' } } });

    await expect(
      resolveAt(io, {
        shared: h => h.fromPackageJson(['package.json', 'apps/shel/package.json'], AUTO),
      })
    ).rejects.toThrow(`Could not resolve '${path.join(WS, 'apps/shel/package.json')}'.`);
  });
});

// One package.json per package, found from the package.json that declares it, as Node would.
describe("each package's package.json", () => {
  const exports = { '.': './index.js', './operators': './operators.js' };
  const dep = (version: string) => ({ name: 'dep', version });
  const app = { 'apps/x/package.json': { dependencies: { dep: '^2.0.0' } } };
  const from = (files: Record<string, unknown>, shared: Shared) =>
    resolveAt(workspace(files), { shared });
  const inApp = (h: ConfigHelpers) => h.fromPackageJson('apps/x/package.json', AUTO);

  it('is the install the declaring folder sees, shared by its secondaries', async () => {
    const shared = await from(
      {
        'package.json': { dependencies: {} },
        'apps/shell/package.json': { dependencies: { rxjs: '^7.0.0' } },
        'node_modules/rxjs/package.json': { version: '7.8.1', exports },
        'apps/shell/node_modules/rxjs/package.json': { version: '7.5.0', exports },
      },
      h => h.fromPackageJson('apps/shell/package.json', AUTO)
    );

    const own = path.join(WS, 'apps/shell/node_modules/rxjs/package.json');
    expect([shared['rxjs']?.packageJson, shared['rxjs/operators']?.packageJson]).toEqual([
      own,
      own,
    ]);
  });

  it.each([
    ['no install', {}],
    ['a version outside the range', { 'node_modules/dep/package.json': dep('1.5.0') }],
    ['another version in the range', { 'node_modules/dep/package.json': dep('2.0.0') }],
  ])("takes the app's install when the root has %s", async (_, root) => {
    const shared = await from(
      { ...app, ...root, 'apps/x/node_modules/dep/package.json': dep('2.1.0') },
      inApp
    );

    expect(shared['dep']).toMatchObject({ version: '2.1.0', requiredVersion: '^2.0.0' });
  });

  it("reads the app's install for a value semver cannot read", async () => {
    const shared = await from(
      {
        'apps/x/package.json': { dependencies: { dep: 'workspace:*' } },
        'node_modules/dep/package.json': dep('1.5.0'),
        'apps/x/node_modules/dep/package.json': dep('2.1.0'),
      },
      inApp
    );

    expect(shared['dep']).toMatchObject({ version: '2.1.0', requiredVersion: '~2.1.0' });
  });

  it.each(['node_modules', 'apps/node_modules'])('walks up to a hoisted %s', async folder => {
    const shared = await from({ ...app, [`${folder}/dep/package.json`]: dep('2.0.0') }, inApp);

    expect(shared['dep']?.packageJson).toBe(path.join(WS, folder, 'dep/package.json'));
  });

  it('takes the range and the install of the first file that declares it', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const files = {
      ...app,
      'libs/y/package.json': { dependencies: { dep: '^1.0.0', other: '^1.0.0' } },
      'apps/x/node_modules/dep/package.json': dep('2.1.0'),
      'libs/y/node_modules/dep/package.json': dep('1.4.0'),
      'libs/y/node_modules/other/package.json': { version: '1.0.0' },
    };
    const both = ['apps/x/package.json', 'libs/y/package.json'];

    const appFirst = await from(files, h => h.fromPackageJson(both, AUTO));
    const libFirst = await from(files, h => h.fromPackageJson([...both].reverse(), AUTO));

    expect(appFirst['dep']).toMatchObject({ version: '2.1.0', requiredVersion: '^2.0.0' });
    expect(libFirst['dep']).toMatchObject({ version: '1.4.0', requiredVersion: '^1.0.0' });
    expect(appFirst['other']?.version).toBe('1.0.0');
  });

  it('keeps the install through .patch, and lets packageJson place it elsewhere', async () => {
    const files = {
      ...app,
      'apps/x/node_modules/dep/package.json': dep('2.1.0'),
      'vendor/dep/package.json': dep('2.5.0'),
    };

    const patched = await from(files, h => inApp(h).patch(['dep'], { singleton: false }));
    const placed = await from(files, h =>
      inApp(h).override({ dep: { packageJson: 'vendor/dep/package.json' } })
    );

    expect(patched['dep']).toMatchObject({ version: '2.1.0', singleton: false });
    expect(placed['dep']?.version).toBe('2.5.0');
  });

  // It is the install that would ship, so the root's is not taken in its place.
  it("names the file when the app's install has an unreadable package.json", async () => {
    const io = workspace({ ...app, 'node_modules/dep/package.json': dep('2.0.0') });
    const broken = path.join(WS, 'apps/x/node_modules/dep/package.json');
    io.setFile(broken, '');

    await expect(resolveAt(io, { shared: inApp })).rejects.toThrow(`Could not read ${broken}`);
  });

  // A wrong case resolves on Windows and macOS, and esbuild and Node look up from the real folder.
  it('looks up from the folder as disk spells it', async () => {
    const io = workspace({
      'apps/x/package.json': app['apps/x/package.json'],
      'Apps/x/package.json': app['apps/x/package.json'],
      'apps/x/node_modules/dep/package.json': dep('2.1.0'),
      'Apps/x/node_modules/dep/package.json': dep('2.1.0'),
    }).setDiskCase(path.join(WS, 'Apps/x'), path.join(WS, 'apps/x'));

    const shared = await resolveAt(io, {
      shared: h => h.fromPackageJson('Apps/x/package.json', AUTO),
    });

    expect(shared['dep']?.packageJson).toBe(path.join(WS, 'apps/x/node_modules/dep/package.json'));
  });

  it('looks up from the real folder of a symlinked app', async () => {
    const other = path.resolve('/other');
    const io = workspace({ 'node_modules/dep/package.json': dep('2.0.0') })
      .setFile(path.join(other, 'x/package.json'), JSON.stringify(app['apps/x/package.json']))
      .setFile(path.join(other, 'node_modules/dep/package.json'), JSON.stringify(dep('2.1.0')))
      .setSymlink(path.join(WS, 'apps/x'), path.join(other, 'x'));

    expect((await resolveAt(io, { shared: inApp }))['dep']?.version).toBe('2.1.0');
  });

  // The cache key holds paths relative to the root, so they must not leave it.
  it('keeps the spelling of a symlinked workspace root', async () => {
    const real = path.resolve('/real');
    const io = createMemoryIo()
      .setFile(path.join(real, 'apps/x/package.json'), JSON.stringify(app['apps/x/package.json']))
      .setFile(path.join(real, 'node_modules/dep/package.json'), JSON.stringify(dep('2.1.0')))
      .setSymlink(WS, real);

    expect((await resolveAt(io, { shared: inApp }))['dep']?.packageJson).toBe(
      path.join(WS, 'node_modules/dep/package.json')
    );
  });

  it.each([
    ['no install', {}],
    ['another version in the range', { 'node_modules/dep/package.json': dep('2.0.0') }],
  ])("keeps the app's install through an .override when the root has %s", async (_, root) => {
    const shared = await from(
      { ...app, ...root, 'apps/x/node_modules/dep/package.json': dep('2.1.0') },
      h => inApp(h).override({ dep: { singleton: false } })
    );

    expect(shared['dep']).toMatchObject({
      version: '2.1.0',
      requiredVersion: '^2.0.0',
      singleton: false,
    });
  });

  it('is read from the workspace root for a hand-written map', async () => {
    const io = workspace({
      'package.json': { dependencies: { rxjs: '^7.0.0' } },
      'node_modules/rxjs/package.json': { version: '7.8.1' },
    });

    expect((await resolveAt(io, { shared: { packages: { rxjs: {} } } }))['rxjs']?.packageJson).toBe(
      path.join(WS, 'node_modules/rxjs/package.json')
    );
  });

  // Every key, imported or not, declared or hand-written.
  it('throws for a package that is not installed', async () => {
    await expect(resolved({ shared: { ghost: {} } }, { ghost: null })).rejects.toThrow(
      `Could not resolve 'ghost' from ${WS}, or from the folder of the package.json that declares ` +
        'it. Install it, or set packageJson on it to say where it is.'
    );
  });
});

describe('normalizing shared', () => {
  // A hand-written key takes the installed version, floored to ~, as a declared 'auto' would.
  it('normalizes a hand-written key with the defaults table', async () => {
    const result = await resolved({ shared: { react: {} } });

    expect(result['react']).toEqual({
      requiredVersion: '~1.0.0',
      singleton: true,
      strictVersion: true,
      version: '1.0.0',
      build: 'package',
      packageJson: path.join(WS, 'node_modules/react/package.json'),
    });
  });

  // The config's platform is the build's; a package carries none.
  it('leaves the top-level platform on the config, not on a package', async () => {
    const result = await resolved({ platform: 'node', shared: { react: {} } });

    expect(result['react']).not.toHaveProperty('platform');
  });

  // Only a wildcard export's target depends on the conditions, so glob lists by the platform.
  it.each([
    ['node' as const, ['p', 'p/srv']],
    ['browser' as const, ['p', 'p/web']],
  ])("globs the wildcard export the config's %s platform resolves", async (platform, keys) => {
    const io = workspace({
      'package.json': { dependencies: { p: '^1.0.0' } },
      'node_modules/p/package.json': {
        name: 'p',
        version: '1.0.0',
        exports: { '.': './index.js', './*': { node: './n/*.js', default: './b/*.js' } },
      },
      'node_modules/p/n/srv.js': '',
      'node_modules/p/b/web.js': '',
    });

    const result = await resolveAt(io, {
      platform,
      shared: { packages: { p: { secondaries: { glob: true } } } },
    });

    expect(Object.keys(result)).toEqual(keys);
  });

  it('normalizes backslashes in shared keys to forward slashes', async () => {
    const config = { shared: { '@scope\\pkg': {} } } as unknown as Declaring;
    const result = await resolved(config);

    expect(Object.keys(result)).toEqual(['@scope/pkg']);
  });

  describe('chunks on a shared package', () => {
    it('keeps chunks when set', async () => {
      const result = await resolved({ shared: { react: { chunks: true } } });

      expect(result['react']!.chunks).toBe(true);
    });

    // Unset is no vote, so the planner can tell it from a value that happens to equal the default.
    it('leaves chunks unset', async () => {
      const result = await resolved({ shared: { react: {} } });

      expect(result['react']).not.toHaveProperty('chunks');
    });

    // Frozen, so a write into it throws a TypeError.
    it("does not write into the user's config", async () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const react = Object.freeze({ chunks: true });

      await expect(resolved({ shared: { react } })).resolves.toBeDefined();
      expect(react.chunks).toBe(true);
    });

    it("gives every entry point of a package bundle the package's chunks, without a warning", async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = await resolved(
        { shared: { '@org/ui': { build: 'package', chunks: false } } },
        { '@org/ui': ['button'] }
      );

      expect(result['@org/ui/button']).toMatchObject({ build: 'package', chunks: false });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  // Config is per package, like an npm package, not per entry point.
  describe('one config per package', () => {
    // A package's entry points are listed from its exports, each with the package's config.
    it('gives every listed entry point its package config, without a warning', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const cfg = {
        singleton: false,
        requiredVersion: '^1.0.0',
        build: 'pool',
        pool: 'a',
      } as const;

      const result = await resolved(
        { shared: { rxjs: cfg, tslib: { singleton: true } } },
        { rxjs: ['operators'] }
      );

      expect(Object.keys(result)).toEqual(['rxjs', 'rxjs/operators', 'tslib']);
      expect(result['rxjs/operators']).toEqual(result['rxjs']);
      expect(result['rxjs/operators']).toMatchObject({
        build: 'pool',
        pool: 'a',
        singleton: false,
      });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('passes a per-package shareScope through normalization', async () => {
    const result = await resolved({
      shared: { react: { shareScope: 'isolated' } },
    });

    expect(result['react']!.shareScope).toBe('isolated');
  });

  it.each(['separate', 'default', 'pakage'])(
    "throws on build: '%s', naming the guide",
    async build => {
      await expect(
        resolved({ shared: { libA: { build } as unknown as DependencyConfig } })
      ).rejects.toThrow(
        "Shared package 'libA' sets build: '" +
          build +
          "'; a shared package takes 'package' (the default) or 'pool'. See " +
          'https://native-federation.com/docs/v5/migration#build.'
      );
    }
  );

  it.each([undefined, ''])("throws when build: 'pool' has pool: %j", async pool => {
    await expect(resolved({ shared: { libA: { build: 'pool', pool } } })).rejects.toThrow(
      "Shared package 'libA' sets build: 'pool' without a pool."
    );
  });

  // The check reads the label as written, however it folds into the bundle name.
  it.each(['-', '_', 'ü'])("accepts build: 'pool' with pool: %j", async pool => {
    const result = await resolved({ shared: { libA: { build: 'pool', pool } } });

    expect(result['libA']).toMatchObject({ build: 'pool', pool });
  });

  describe('shareScope', () => {
    it('writes the top-level scope onto a package that sets none', async () => {
      const result = await resolved({ shareScope: 'x', shared: { react: {} } });

      expect(result['react']!.shareScope).toBe('x');
    });

    it("prefers the package's own scope", async () => {
      const result = await resolved({ shareScope: 'x', shared: { react: { shareScope: 'y' } } });

      expect(result['react']!.shareScope).toBe('y');
    });

    // `||`: under a top-level scope no package can pick the default scope.
    it("lets a package's shareScope: '' inherit the top-level scope", async () => {
      const result = await resolved({ shareScope: 'x', shared: { react: { shareScope: '' } } });

      expect(result['react']!.shareScope).toBe('x');
    });

    it('writes no field for an empty scope', async () => {
      const result = await resolved({ shared: { react: { shareScope: '' } } });

      expect(result['react']).not.toHaveProperty('shareScope');
    });

    it('keeps a package bundle out of the scope', async () => {
      const result = await resolved({ shareScope: 'x', shared: { react: {} } });

      expect(sharedBundleOf('react', result['react']!, 'browser')).toBe('react-13d95522');
    });
  });

  it('passes a per-package pool through normalization', async () => {
    const result = await resolved({
      shared: { react: { pool: 'critical' } },
    });

    expect(result['react']!.pool).toBe('critical');
  });

  it('omits pool when it is not configured', async () => {
    const result = await resolved({
      shared: { react: {} },
    });

    expect(result['react']!.pool).toBeUndefined();
    expect(result['react']).not.toHaveProperty('pool');
  });

  it('normalizes preload to true when it is set', async () => {
    const result = await resolved({
      shared: { 'chart-lib': { preload: true } },
    });

    expect(result['chart-lib']!.preload).toBe(true);
  });

  // An explicit false and an absent flag must publish the same remoteEntry.json.
  it.each([[{}], [{ preload: false }]])('omits preload when it is %j', async sharedConfig => {
    const result = await resolved({
      shared: { 'chart-lib': sharedConfig },
    });

    expect(result['chart-lib']).not.toHaveProperty('preload');
  });

  // preload is a package field: the main entry's value applies to every entry point.
  it('sets preload on every entry point of a package whose main entry sets it', async () => {
    const result = await resolved(
      { shared: { 'chart-lib': { build: 'package', preload: true }, rxjs: {} } },
      { 'chart-lib': ['extras'] }
    );

    expect(result['chart-lib/extras']!.preload).toBe(true);
    expect(result['rxjs']).not.toHaveProperty('preload');
  });

  // Each record lists its own chunks, so a package in a bundle with others preloads only its own.
  it.each([
    ['a package bundle', {}],
    ['a pool bundle', { build: 'pool', pool: 'p1' }],
  ] as const)('stays quiet about a preload package in %s', async (_, cfg) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await resolved({ shared: { 'chart-lib': { ...cfg, preload: true } } });

    expect(warn).not.toHaveBeenCalled();
  });
});

describe('secondaries', () => {
  const declaring = () =>
    workspace({
      'package.json': { dependencies: { rxjs: '^7.0.0', lib: '^1.0.0' } },
      'node_modules/rxjs/package.json': { version: '7.0.0' },
      'node_modules/lib/package.json': { version: '1.0.0' },
    });
  const resolveFrom = (io: MemoryIo, shared: Shared) => resolveAt(io, { shared });

  it.each<[string, Shared]>([
    [
      'the base cfg',
      h => h.fromPackageJson('package.json', { includeSecondaries: true } as DependencyConfig),
    ],
    [
      'a .patch',
      h =>
        h
          .fromPackageJson('package.json')
          .patch(['rxjs'], { includeSecondaries: false } as DependencyConfig),
    ],
    [
      'an .override',
      h =>
        h
          .fromPackageJson('package.json')
          .override({ rxjs: { includeSecondaries: {} } as DependencyConfig }),
    ],
    [
      'a hand-written key',
      { packages: { rxjs: { includeSecondaries: true } as DependencyConfig } },
    ],
  ])('throws for includeSecondaries in %s, naming secondaries and the guide', async (_, shared) => {
    await expect(resolveFrom(declaring(), shared)).rejects.toThrow(
      'includeSecondaries was removed in v5. Use secondaries: { prune, glob, include, exclude }. ' +
        `See ${MIGRATION_GUIDE}#secondaries.`
    );
  });

  // One message for every shape: the guide maps each 4.x shape to its secondaries.
  it.each([[{ keepAll: true }], [{ resolveGlob: true }], [{ keepAll: true, resolveGlob: true }]])(
    'throws the same message for includeSecondaries: %j',
    async includeSecondaries => {
      const shared: Shared = h =>
        h.fromPackageJson('package.json', { includeSecondaries } as DependencyConfig);

      await expect(resolveFrom(declaring(), shared)).rejects.toThrow(
        'includeSecondaries was removed in v5. Use secondaries: { prune, glob, include, exclude }. ' +
          `See ${MIGRATION_GUIDE}#secondaries.`
      );
    }
  );

  it('throws for version, naming requiredVersion and the guide', async () => {
    const shared = { packages: { rxjs: { version: '7.1.0' } as DependencyConfig } };

    await expect(resolveFrom(declaring(), shared)).rejects.toThrow(
      'version on a shared or mapping package was removed in v5. Use requiredVersion for the ' +
        'range, or requiredVersion: { version } to override the version in its package.json. ' +
        `See ${MIGRATION_GUIDE}#version.`
    );
  });

  it('throws for a subpath key in a hand-written map, naming secondaries.include', async () => {
    const shared = { packages: { rxjs: {}, 'rxjs/operators': {} } };

    await expect(resolveFrom(declaring(), shared)).rejects.toThrow(
      "A subpath in shared.packages ('rxjs/operators') was removed in v5. Use secondaries: " +
        `{ include: ['rxjs/operators'] } on 'rxjs'. See ${MIGRATION_GUIDE}#secondaries.`
    );
  });

  // Only secondaries merges deeply; prune replaces, include and exclude union.
  it('merges secondaries of two .patch calls deeply', async () => {
    const io = declaring().setFile(
      path.join(WS, 'node_modules/lib/package.json'),
      JSON.stringify({
        version: '1.0.0',
        exports: { '.': './index.js', './a': './a.js', './b': './b.js', './c': './c.js' },
      })
    );

    const shared = await resolveShared(io, h =>
      h
        .fromPackageJson('package.json', AUTO)
        .only(['lib'])
        .patch(['lib'], { secondaries: { prune: false, exclude: ['lib/a'], include: ['lib/b'] } })
        .patch(['lib'], { secondaries: { prune: true, exclude: ['lib/c'] } })
    );

    expect(shared['lib']!.secondaries).toEqual({
      prune: true,
      include: ['lib/b'],
      exclude: ['lib/a', 'lib/c'],
    });
  });

  // Base cfg and glob: a later .patch keeps the base's glob and its excludes.
  it('merges a .patch into the base cfg secondaries, keeping glob', async () => {
    const io = declaring()
      .setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({
          version: '1.0.0',
          exports: { '.': './index.js', './a': './a.js', './w/*': './w/*.js' },
        })
      )
      .setFile(path.join(WS, 'node_modules/lib/w/x.js'), '');

    const shared = await resolveShared(io, h =>
      h
        .fromPackageJson('package.json', {
          ...AUTO,
          secondaries: { glob: true, exclude: ['lib/a'] },
        })
        .only(['lib'])
        .patch(['lib'], { secondaries: { prune: false } })
    );

    expect(Object.keys(flattened(shared))).toEqual(['lib', 'lib/w/x']);
    expect(shared['lib']!.secondaries).toEqual({ prune: false, include: [], exclude: ['lib/a'] });
  });

  it.each<[string, Shared]>([
    ['an array', h => h.fromPackageJson('package.json', { secondaries: [] as never })],
    [
      '{ keepAll: true }',
      h => h.fromPackageJson('package.json', { secondaries: { keepAll: true } as never }),
    ],
    [
      'a string include',
      h =>
        h.fromPackageJson('package.json', { secondaries: { include: 'lib/locales/de' as never } }),
    ],
    [
      'a string patched over an object',
      h =>
        h
          .fromPackageJson('package.json', { secondaries: { include: ['lib/a'] } })
          .patch(['lib'], { secondaries: 'lib/locales' as never }),
    ],
    [
      'a string include patched over an array',
      h =>
        h
          .fromPackageJson('package.json', { secondaries: { include: ['lib/a'] } })
          .patch(['lib'], { secondaries: { include: 'lib/b' as never } }),
    ],
  ])('throws for secondaries as %s, naming the package and the fields', async (_, shared) => {
    await expect(resolveFrom(declaring(), shared)).rejects.toThrow(
      /^Package '(lib|rxjs)' sets secondaries: .*; it takes \{ prune, glob, include, exclude \}/
    );
  });

  // An include is an explicit request, so it throws before any walk.
  it('throws for a secondaries.include that does not resolve', async () => {
    const shared: Shared = h =>
      h
        .fromPackageJson('package.json', AUTO)
        .patch(['lib'], { secondaries: { include: ['lib/sub'] } });

    await expect(resolveFrom(declaring(), shared)).rejects.toThrow(
      `secondaries.include of 'lib' names 'lib/sub', which is no entry point of ` +
        `${path.join(WS, 'node_modules/lib/package.json')}. Name entry points in full, such ` +
        "as 'lib/sub', or 'lib' for the main one, each in a .patch of its own package."
    );
  });

  // The record and its policy survive, so the prune can record what reaches the package.
  it.each([[['lib']], [['*', 'lib']]])(
    'keeps the record of a package exclude: %j leaves without an entry point',
    async exclude => {
      const io = declaring().setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '1.0.0', exports: { '.': './index.js' } })
      );

      const shared = await resolveShared(io, h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['lib'])
          .patch(['lib'], { secondaries: { exclude } })
      );

      expect(shared['lib']!.entryPoints).toEqual({});
      expect(shared['lib']!.secondaries).toEqual({ prune: true, include: [], exclude });
    }
  );

  // One record per package: its config and packageJson once, its entry points by specifier.
  it('holds the normalized shared by package, a custom key as a package of its own', async () => {
    const packageJson = path.join(WS, 'node_modules/lib/package.json');
    const io = declaring()
      .setFile(
        packageJson,
        JSON.stringify({ version: '1.0.0', exports: { '.': './index.js', './a': './a.js' } })
      )
      .setFile(path.join(WS, 'vendor/env.js'), '');

    const shared = await resolveShared(io, h =>
      h
        .fromPackageJson('package.json', AUTO)
        .only(['lib'])
        .custom({ 'config/env': { entryPoint: 'vendor/env.js', version: '1.0.0' } })
    );

    expect(shared).toEqual({
      lib: {
        ...AUTO,
        requiredVersion: { declared: '^1.0.0' },
        build: 'package',
        packageJson,
        secondaries: { prune: true, include: [], exclude: [] },
        entryPoints: { lib: {}, 'lib/a': {} },
      },
      'config/env': {
        ...AUTO,
        requiredVersion: { version: '1.0.0' },
        build: 'package',
        custom: { file: path.join(WS, 'vendor/env.js'), esm: false },
        secondaries: { prune: true, include: [], exclude: [] },
        entryPoints: { 'config/env': {} },
      },
    });
  });

  // One custom key and one package record under a name would be one specifier published twice.
  describe('a custom key next to a package record', () => {
    const rxjs = () =>
      declaring().setFile(
        path.join(WS, 'node_modules/rxjs/package.json'),
        JSON.stringify({ version: '7.0.0', exports: { '.': './i.js', './operators': './o.js' } })
      );
    const custom = { entryPoint: 'vendor/rxjs.js', version: '7.0.0' };
    const resolve = (io: MemoryIo, key: string) =>
      resolveShared(io, h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['rxjs'])
          .custom({ [key]: custom })
      );

    it('throws for a key equal to or under the record', async () => {
      await expect(resolve(rxjs(), 'rxjs')).rejects.toThrow(
        "shared.custom 'rxjs' is the shared package 'rxjs'"
      );
      await expect(resolve(rxjs(), 'rxjs/operators')).rejects.toThrow(
        "shared.custom 'rxjs/operators' is under the shared package 'rxjs'"
      );
    });
  });

  it('lists the secondaries of a hand-written key too', async () => {
    const io = declaring().setFile(
      path.join(WS, 'node_modules/lib/package.json'),
      JSON.stringify({ version: '1.0.0', exports: { '.': './index.js', './a': './a.js' } })
    );

    expect(Object.keys(await resolveFrom(io, { packages: { lib: {} } }))).toEqual(['lib', 'lib/a']);
  });
});
