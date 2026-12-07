import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { fromPackageJson } from './from-package-json.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { logger } from '../utils/logger.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import type {
  DependencyConfig,
  NormalizedDependencyConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';

const WS = path.resolve('/ws');

const resolveAt = (io: MemoryIo, config: FederationConfig) =>
  resolveSharedConfig(
    { io, repo: createPackageJsonRepository(io) },
    withNativeFederation(config),
    WS
  );

// A config with a 4.x-style map, put where v5 reads it; the root package.json declares each key's
// package, and nothing is installed.
type Declaring = Omit<FederationConfig, 'shared'> & { shared?: Record<string, DependencyConfig> };
const resolved = ({ shared, ...config }: Declaring) => {
  const keys = Object.keys(shared ?? {}).map(key =>
    inferPackageFromSecondary(key.replace(/\\/g, '/'))
  );
  const io = createMemoryIo().setFile(
    path.join(WS, 'package.json'),
    JSON.stringify({ dependencies: Object.fromEntries(keys.map(key => [key, '^1.0.0'])) })
  );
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
    shared => {
      expect(resolveAt(createMemoryIo(), { shared })).toEqual({});
    }
  );

  it('throws for a package map directly in shared, naming the v5 form and the guide', () => {
    const run = () =>
      resolveAt(createMemoryIo(), { shared: { rxjs: {} } as unknown as SharedDependenciesConfig });

    expect(run).toThrow("'shared' takes only 'packages' and 'custom', and has 'rxjs'.");
    expect(run).toThrow('Use shared: fromPackageJson(cfg)');
    expect(run).toThrow(`${MIGRATION_GUIDE}#shared`);
  });

  it('throws for custom entries, which this core does not read yet', () => {
    expect(() =>
      resolveAt(createMemoryIo(), {
        shared: { custom: { x: {} } } as unknown as SharedDependenciesConfig,
      })
    ).toThrow("shared.custom has 'x'");
  });

  // fromPackageJson() already returns { packages, custom }.
  it.each([
    ['the builder', () => fromPackageJson()],
    ['its data', () => fromPackageJson().get()],
  ])('throws for %s nested in packages, naming shared: fromPackageJson(...)', (_, nested) => {
    expect(() =>
      resolveAt(createMemoryIo(), {
        shared: { packages: nested() } as unknown as SharedDependenciesConfig,
      })
    ).toThrow('Write shared: fromPackageJson(...).');
  });

  it('throws for a recorded call it does not know, naming it', () => {
    const shared = fromPackageJson().get();
    (shared.packages as { ops: unknown[] }).ops.push({ kind: 'teleport' });

    expect(() => resolveAt(workspace({ 'package.json': {} }), { shared })).toThrow(
      "records a call this core does not know, 'teleport'"
    );
  });
});

describe('a recorded fromPackageJson() chain', () => {
  it('without shared, shares nothing, with an info line', () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const io = workspace({ 'package.json': { dependencies: { a: '^1.0.0' } } });

    expect(resolveAt(io, {})).toEqual({});
    expect(info).toHaveBeenCalledWith('Nothing is shared: the config has no shared.');
  });

  it.each([
    ['{}', {}],
    ['a chain that selects nothing', fromPackageJson().only(['a']).only(['b'])],
  ])('warns once when %s shares nothing', (_, shared) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = workspace({ 'package.json': { dependencies: { a: '1', b: '1' } } });

    expect(resolveAt(io, { shared })).toEqual({});
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('shared selects no package'));
  });

  it('builds every dependency per package without a base config', () => {
    const io = workspace({ 'package.json': { dependencies: { a: '^1.0.0' } } });

    expect(resolveAt(io, { shared: fromPackageJson() })['a']).toMatchObject({
      singleton: true,
      strictVersion: true,
      requiredVersion: '^1.0.0',
      build: 'package',
    });
  });

  it('selects with only(), as 4.x did', () => {
    const io = workspace({ 'package.json': { dependencies: { a: '1', b: '1', '@o/c': '1' } } });

    expect(
      Object.keys(resolveAt(io, { shared: fromPackageJson(AUTO).only(['a', '@o/*']) }))
    ).toEqual(['a', '@o/c']);
  });

  it('reads several projectPaths, the first declaring folder winning, and warns on a mismatch', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = workspace({
      'package.json': { dependencies: { a: '^1.0.0' } },
      'libs/x/package.json': { dependencies: { a: '~1.2.0', b: '^2.0.0' } },
    });

    const shared = resolveAt(io, { shared: fromPackageJson(AUTO, ['.', 'libs/x']) });

    expect([shared['a']?.requiredVersion, shared['b']?.requiredVersion]).toEqual([
      '^1.0.0',
      '^2.0.0',
    ]);
    expect(warn).toHaveBeenCalledWith(
      `'a' is declared as '^1.0.0' in ${path.join(WS, 'package.json')} and as '~1.2.0' in ` +
        `${path.join(WS, 'libs/x/package.json')}; the first projectPath that declares it wins.`
    );
  });

  // A typo in projectPath would otherwise share nothing, and the remote bundle its own copies.
  it('throws for a projectPath folder without a package.json', () => {
    const io = workspace({ 'package.json': { dependencies: { a: '^1.0.0' } } });

    expect(() => resolveAt(io, { shared: fromPackageJson(AUTO, ['.', 'apps/shel']) })).toThrow(
      `fromPackageJson() reads projectPath 'apps/shel', and ` +
        `${path.join(WS, 'apps/shel/package.json')} does not exist.`
    );
  });
});

// F2(1): one package.json per package, resolved from the folder that declares it.
describe("each package's package.json", () => {
  it('is the install nearest the declaring folder, shared by its secondaries', () => {
    const io = workspace({
      'package.json': { dependencies: {} },
      'apps/shell/package.json': { dependencies: { rxjs: '^7.0.0' } },
      'node_modules/rxjs/package.json': { version: '7.8.1' },
      'apps/shell/node_modules/rxjs/package.json': { version: '7.5.0' },
    });

    const shared = resolveAt(io, {
      shared: fromPackageJson(AUTO, 'apps/shell').override({ 'rxjs/operators': { ...AUTO } }),
    });

    const own = path.join(WS, 'apps/shell/node_modules/rxjs/package.json');
    expect([shared['rxjs']?.packageJson, shared['rxjs/operators']?.packageJson]).toEqual([
      own,
      own,
    ]);
  });

  // Every other path normalize reads is in its on-disk spelling; this one must agree with them.
  it('reads an absolute projectPath in its on-disk spelling', () => {
    const misCased = path.resolve('/drive/app');
    const onDisk = path.resolve('/DRIVE/app');
    const io = createMemoryIo()
      .setDiskCase(misCased, onDisk)
      .setFile(path.join(onDisk, 'package.json'), JSON.stringify({ dependencies: { a: '1' } }))
      .setFile(path.join(onDisk, 'node_modules/a/package.json'), '{"version":"1.0.0"}');

    const shared = resolveAt(io, {
      shared: fromPackageJson(AUTO, [misCased, 'x', '..'].join(path.sep)),
    });

    expect(shared['a']?.packageJson).toBe(path.join(onDisk, 'node_modules/a/package.json'));
  });

  it('is read from the workspace root for a hand-written map', () => {
    const io = workspace({
      'package.json': { dependencies: { rxjs: '^7.0.0' } },
      'node_modules/rxjs/package.json': { version: '7.8.1' },
    });

    expect(resolveAt(io, { shared: { packages: { rxjs: {} } } })['rxjs']?.packageJson).toBe(
      path.join(WS, 'node_modules/rxjs/package.json')
    );
  });

  it('is absent for a declared package that is not installed', () => {
    expect(resolved({ shared: { ghost: {} } })['ghost']).not.toHaveProperty('packageJson');
  });
});

describe('normalizing shared', () => {
  // requiredVersion stays the literal 'auto' until sharing/05 (D26).
  it('normalizes a hand-written key with the defaults table', () => {
    const result = resolved({ shared: { react: {} } });

    expect(result['react']).toEqual({
      requiredVersion: 'auto',
      singleton: true,
      strictVersion: true,
      version: undefined,
      includeSecondaries: undefined,
      packageInfo: undefined,
      platform: 'browser',
      build: 'default',
    });
  });

  it('inherits the top-level platform when a shared entry omits one', () => {
    const result = resolved({
      platform: 'node',
      shared: { react: {} },
    });

    expect(result['react']!.platform).toBe('node');
  });

  it('normalizes backslashes in shared keys to forward slashes', () => {
    const config = { shared: { 'scope\\pkg': {} } } as unknown as Declaring;
    const result = resolved(config);

    expect(Object.keys(result)).toEqual(['scope/pkg']);
  });

  it('removes shared externals that are in the skip list', () => {
    const result = resolved({
      shared: { react: {}, skipped: {} },
      skip: ['skipped'],
    });

    expect(Object.keys(result)).toEqual(['react']);
  });

  // An external without build is built in browser-shared/node-shared, which takes the global
  // chunks, so its own value can only be reported, never applied (core#216).
  describe('chunks on a shared external', () => {
    it.each([
      [false, true],
      [true, false],
    ])('warns when chunks: %s is set without build under global chunks: %s', (own, global) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({ chunks: global, shared: { react: { chunks: own } } });

      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toContain("'react'");
      expect(result['react']!.chunks).toBeUndefined();
    });

    it('warns under the default global chunks, which is true', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved({ shared: { rxjs: { singleton: true, chunks: false } } });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'rxjs'"));
    });

    it('does not warn when chunks matches the global value', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved({ chunks: false, shared: { react: { chunks: false } } });

      expect(warn).not.toHaveBeenCalled();
    });

    // shareAll({ chunks: false }) copies the value onto every package and secondary.
    it('reports each package once, however many of its secondaries inherit the value', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved({
        shared: {
          '@angular/core': { chunks: false },
          '@angular/core/rxjs-interop': { chunks: false },
          rxjs: { chunks: false },
          'rxjs/operators': { chunks: false },
        },
      });

      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toContain("'@angular/core', 'rxjs'");
      expect(warn.mock.calls[0]![0]).not.toContain('rxjs-interop');
    });

    it('does not report an external in the skip list', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved({ shared: { skipped: { chunks: false }, kept: {} }, skip: ['skipped'] });

      expect(warn).not.toHaveBeenCalled();
    });

    it('keeps chunks on an external with a bundle of its own', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        chunks: false,
        shared: { react: { chunks: true, build: 'package' } },
      });

      expect(warn).not.toHaveBeenCalled();
      expect(result['react']!.chunks).toBe(true);
    });

    // Unset is no vote, so the planner can tell it from a value that happens to equal the global.
    it('leaves chunks unset on an external with a bundle of its own that does not set it', () => {
      const result = resolved({ shared: { react: { build: 'package' } } });

      expect(result['react']).not.toHaveProperty('chunks');
    });

    // The direction the old check reset in place, which a frozen object turns into a TypeError.
    it("does not write into the user's config", () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const react = Object.freeze({ chunks: true });

      expect(() => resolved({ chunks: false, shared: { react } })).not.toThrow();
      expect(react.chunks).toBe(true);
    });

    // A normalized config passed back in carries build: 'default'; it is not a bundle of its own.
    it("warns for an explicit build: 'default' like for no build", () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: { rxjs: { build: 'default', chunks: false } as unknown as DependencyConfig },
      });

      expect(warn).toHaveBeenCalledOnce();
      expect(result['rxjs']!.chunks).toBeUndefined();
    });

    // W15: chunks is a package setting, so the main entry's value builds the whole package.
    it("gives entries of one package the package's chunks, with one warning", () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: {
          '@org/ui/button': { build: 'package', chunks: false },
          '@org/ui': { build: 'package', chunks: true },
          '@org/ui/card': { build: 'package', chunks: false },
        },
      });

      expect(Object.values(result).map(cfg => cfg.chunks)).toEqual([true, true, true]);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toContain(
        "Entry points of shared package '@org/ui' set different chunks."
      );
    });

    it('does not warn when an entry of a package bundle leaves chunks unset', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved({
        shared: {
          '@org/ui': { build: 'package', chunks: false },
          '@org/ui/button': { build: 'package' },
        },
      });

      expect(warn).not.toHaveBeenCalled();
    });

    it('warns when members of one pool disagree, naming the pool bundle', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved({
        shared: {
          libA: { build: 'pool', pool: 'p1', chunks: true },
          libB: { build: 'pool', pool: 'p1', chunks: false },
        },
      });

      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toContain("'browser-pool-p1'");
    });

    // Platform stays per entry point; chunks still comes from the package.
    it('gives an entry built for another platform the package chunks', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: {
          '@org/ui': { build: 'package', chunks: true },
          '@org/ui/server': { build: 'package', chunks: false, platform: 'node' },
        },
      });

      expect(result['@org/ui/server']).toMatchObject({ chunks: true, platform: 'node' });
      expect(warn).toHaveBeenCalledOnce();
    });
  });

  // W15: config is per package, like an npm package, not per entry point.
  describe('one config per package', () => {
    const fields = ({
      requiredVersion,
      singleton,
      strictVersion,
      version,
      pool,
    }: NormalizedDependencyConfig) => ({
      requiredVersion,
      singleton,
      strictVersion,
      version,
      pool,
    });

    it("gives every entry point the main entry's config, wherever it is listed", () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const main = {
        requiredVersion: '^7.0.0',
        singleton: true,
        strictVersion: true,
        version: '7.8.1',
        pool: 'a',
      };

      const result = resolved({
        shared: {
          'rxjs/operators': {
            requiredVersion: '^6.0.0',
            singleton: false,
            strictVersion: false,
            version: '6.0.0',
            pool: 'b',
          },
          rxjs: main,
        },
      });

      expect(fields(result['rxjs/operators']!)).toEqual(main);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toBe(
        "Entry points of shared package 'rxjs' set different requiredVersion, singleton, " +
          'strictVersion, version, pool. A package is shared with one config, taken from its ' +
          "main entry; the other entry points' values are ignored. Set them once, on 'rxjs'."
      );
    });

    it('takes the config from the first entry point listed when there is no main entry', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: {
          '@org/ui/table': { singleton: true, pool: 'a' },
          '@org/ui/button': { singleton: true, pool: 'b' },
        },
      });

      expect(result['@org/ui/button']!.pool).toBe('a');
      expect(warn.mock.calls[0]![0]).toContain("taken from its first entry point, '@org/ui/table'");
    });

    // The pool picks the bundle, so the package is built where its record says it lives.
    it('builds every entry point in the pool of the package', () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: {
          rxjs: { build: 'pool', pool: 'a' },
          'rxjs/operators': { build: 'pool', pool: 'b' },
        },
      });

      expect(result['rxjs/operators']).toMatchObject({ build: 'pool', pool: 'a' });
    });

    it('lets an entry point that leaves a field unset inherit it silently', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: { rxjs: { singleton: true, pool: 'a' }, 'rxjs/operators': {} },
      });

      expect(result['rxjs/operators']).toMatchObject({ singleton: true, pool: 'a' });
      expect(warn).not.toHaveBeenCalled();
    });

    // The shapes shareAll() and share() return: shareAll() resolves 'auto' to a range and sets no
    // version, while share() with requiredVersion 'auto' also stamps the version it read.
    it('does not report a version core derived for a share() entry under a shareAll() root', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const root = { singleton: true, strictVersion: true, requiredVersion: '^20.1.0' };

      const result = resolved({
        shared: {
          '@angular/common': root,
          '@angular/common/locales/de': { ...root, version: '20.1.0' },
        },
      });

      expect(result['@angular/common/locales/de']!.version).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    });

    it('reports a version set apart from the version of the package', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved({
        shared: { rxjs: { version: '7.8.1' }, 'rxjs/operators': { version: '7.0.0' } },
      });

      expect(warn.mock.calls[0]![0]).toContain("'rxjs' set different version.");
    });

    // build and pool move together, so a secondary's pool never outlives its build.
    it('builds a package whose entry points mix build and pool, with one warning', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: {
          rxjs: { build: 'package' },
          'rxjs/operators': { build: 'pool', pool: 'x', shareScope: 'other' },
        },
      });

      expect(result['rxjs/operators']).toMatchObject({ build: 'package' });
      expect(result['rxjs/operators']).not.toHaveProperty('pool');
      expect(result['rxjs/operators']).not.toHaveProperty('shareScope');
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toContain('set different build, pool, shareScope.');
    });

    it('lets an entry point inherit chunks with the build it applies to, without a warning', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: { rxjs: { build: 'package', chunks: false }, 'rxjs/operators': {} },
      });

      expect(result['rxjs/operators']).toMatchObject({ build: 'package', chunks: false });
      expect(warn).not.toHaveBeenCalled();
    });

    it('ignores preload set on an entry point apart from its package', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: { 'chart-lib': {}, 'chart-lib/extras': { preload: true } },
      });

      expect(result['chart-lib/extras']).not.toHaveProperty('preload');
      expect(warn.mock.calls[0]![0]).toContain('set different preload.');
    });

    it('lets a skipped main entry configure nothing', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved({
        shared: { rxjs: { pool: 'a' }, 'rxjs/operators': { pool: 'b' } },
        skip: ['rxjs'],
      });

      expect(Object.keys(result)).toEqual(['rxjs/operators']);
      expect(result['rxjs/operators']!.pool).toBe('b');
      expect(warn).not.toHaveBeenCalled();
    });

    it('leaves agreeing entry points and other packages alone', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const cfg = { singleton: true, strictVersion: true, requiredVersion: '^7.0.0' };

      const result = resolved({
        shared: { rxjs: cfg, 'rxjs/operators': cfg, tslib: { singleton: false } },
      });

      expect(fields(result['rxjs/operators']!)).toEqual(fields(result['rxjs']!));
      expect(result['tslib']!.singleton).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('passes a per-external shareScope through normalization', () => {
    const result = resolved({
      shared: { react: { shareScope: 'isolated' } },
    });

    expect(result['react']!.shareScope).toBe('isolated');
  });

  it.each([undefined, '', '-'])("throws when build: 'pool' has pool: %j", pool => {
    expect(() => resolved({ shared: { libA: { build: 'pool', pool } } })).toThrow(
      "Shared package 'libA' sets build: 'pool' without a pool."
    );
  });

  it('passes a per-external pool through normalization', () => {
    const result = resolved({
      shared: { react: { pool: 'critical' } },
    });

    expect(result['react']!.pool).toBe('critical');
  });

  it('omits pool when it is not configured', () => {
    const result = resolved({
      shared: { react: {} },
    });

    expect(result['react']!.pool).toBeUndefined();
    expect(result['react']).not.toHaveProperty('pool');
  });

  it('normalizes preload to true when it is set', () => {
    const result = resolved({
      shared: { 'chart-lib': { preload: true } },
    });

    expect(result['chart-lib']!.preload).toBe(true);
  });

  // An explicit false and an absent flag must publish the same remoteEntry.json.
  it.each([[{}], [{ preload: false }]])('omits preload when it is %j', sharedConfig => {
    const result = resolved({
      shared: { 'chart-lib': sharedConfig },
    });

    expect(result['chart-lib']).not.toHaveProperty('preload');
  });

  // preload is a package field: the main entry's value applies to every entry point.
  it('sets preload on every entry point of a package whose main entry sets it', () => {
    const result = resolved({
      shared: {
        'chart-lib': { build: 'package', preload: true },
        'chart-lib/extras': { build: 'package' },
        rxjs: {},
      },
    });

    expect(result['chart-lib/extras']!.preload).toBe(true);
    expect(result['rxjs']).not.toHaveProperty('preload');
  });

  // Each record lists its own chunks, so a package in a bundle with others preloads only its own.
  it.each([
    ['the combined bundle', {}],
    ['a pool bundle', { build: 'pool', pool: 'p1' }],
  ] as const)('stays quiet about a preload package in %s', (_, cfg) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    resolved({ shared: { 'chart-lib': { ...cfg, preload: true } } });

    expect(warn).not.toHaveBeenCalled();
  });
});
