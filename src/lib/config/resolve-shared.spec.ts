import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { fromPackageJson } from './from-package-json.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { logger } from '../utils/logger.js';
import { flattened } from './__test-helpers__/shared-packages.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import type {
  DependencyConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';

const WS = path.resolve('/ws');

const resolveAt = (io: MemoryIo, config: FederationConfig) =>
  flattened(
    resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      withNativeFederation(config),
      WS
    )
  );

// A config with a 4.x-style map, put where v5 reads it; the root package.json declares each key's
// package, and nothing is installed.
// `installed` installs a package with those `exports` subpaths, each a script.
type Declaring = Omit<FederationConfig, 'shared'> & { shared?: Record<string, DependencyConfig> };
const resolved = ({ shared, ...config }: Declaring, installed: Record<string, string[]> = {}) => {
  const keys = Object.keys(shared ?? {}).map(key =>
    inferPackageFromSecondary(key.replace(/\\/g, '/'))
  );
  const io = createMemoryIo().setFile(
    path.join(WS, 'package.json'),
    JSON.stringify({ dependencies: Object.fromEntries(keys.map(key => [key, '^1.0.0'])) })
  );
  for (const [name, subpaths] of Object.entries(installed)) {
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
    const exports = { '.': './index.js', './operators': './operators.js' };
    const io = workspace({
      'package.json': { dependencies: {} },
      'apps/shell/package.json': { dependencies: { rxjs: '^7.0.0' } },
      'node_modules/rxjs/package.json': { version: '7.8.1', exports },
      'apps/shell/node_modules/rxjs/package.json': { version: '7.5.0', exports },
    });

    const shared = resolveAt(io, { shared: fromPackageJson(AUTO, 'apps/shell') });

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
    const config = { shared: { '@scope\\pkg': {} } } as unknown as Declaring;
    const result = resolved(config);

    expect(Object.keys(result)).toEqual(['@scope/pkg']);
  });

  it('removes shared externals that are in the skip list', () => {
    const result = resolved({
      shared: { react: {}, skipped: {} },
      skip: ['skipped'],
    });

    expect(Object.keys(result)).toEqual(['react']);
  });

  // foo is not installed, so its include would throw if the skip came after the listing.
  it('neither lists nor checks the secondaries of a skipped package', () => {
    const result = resolved({
      shared: { react: {}, foo: { secondaries: { include: ['x'] } } },
      skip: ['foo'],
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

    it('reports each package once, however many of its secondaries inherit the value', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      resolved(
        { shared: { '@angular/core': { chunks: false }, rxjs: { chunks: false } } },
        { '@angular/core': ['rxjs-interop'], rxjs: ['operators'] }
      );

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

    it("gives every entry point of a package bundle the package's chunks, without a warning", () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolved(
        { shared: { '@org/ui': { build: 'package', chunks: false } } },
        { '@org/ui': ['button'] }
      );

      expect(result['@org/ui/button']).toMatchObject({ build: 'package', chunks: false });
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
  });

  // W15: config is per package, like an npm package, not per entry point.
  describe('one config per package', () => {
    // A package's entry points are listed from its exports, each with the package's config.
    it('gives every listed entry point its package config, without a warning', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const cfg = {
        singleton: false,
        requiredVersion: '^7.0.0',
        build: 'pool',
        pool: 'a',
      } as const;

      const result = resolved(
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
    const result = resolved(
      { shared: { 'chart-lib': { build: 'package', preload: true }, rxjs: {} } },
      { 'chart-lib': ['extras'] }
    );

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

describe('secondaries', () => {
  const declaring = () =>
    workspace({ 'package.json': { dependencies: { rxjs: '^7.0.0', lib: '^1.0.0' } } });

  it.each<[string, FederationConfig['shared']]>([
    ['the base cfg', fromPackageJson({ includeSecondaries: true } as DependencyConfig)],
    [
      'a .patch',
      fromPackageJson().patch(['rxjs'], { includeSecondaries: false } as DependencyConfig),
    ],
    [
      'an .override',
      fromPackageJson().override({ rxjs: { includeSecondaries: {} } as DependencyConfig }),
    ],
    [
      'a hand-written key',
      { packages: { rxjs: { includeSecondaries: true } as DependencyConfig } },
    ],
  ])('throws for includeSecondaries in %s, naming secondaries and the guide', (_, shared) => {
    expect(() => resolveAt(declaring(), { shared })).toThrow(
      'includeSecondaries was removed in v5. Use secondaries: { prune, glob, include, exclude }. ' +
        `See ${MIGRATION_GUIDE}#secondaries.`
    );
  });

  // One message for every shape: the guide maps each 4.x shape to its secondaries.
  it.each([[{ keepAll: true }], [{ resolveGlob: true }], [{ keepAll: true, resolveGlob: true }]])(
    'throws the same message for includeSecondaries: %j',
    includeSecondaries => {
      const shared = fromPackageJson({ includeSecondaries } as DependencyConfig);

      expect(() => resolveAt(declaring(), { shared })).toThrow(
        'includeSecondaries was removed in v5. Use secondaries: { prune, glob, include, exclude }. ' +
          `See ${MIGRATION_GUIDE}#secondaries.`
      );
    }
  );

  it('throws for a subpath key in a hand-written map, naming secondaries.include', () => {
    const shared = { packages: { rxjs: {}, 'rxjs/operators': {} } };

    expect(() => resolveAt(declaring(), { shared })).toThrow(
      "A subpath in shared.packages ('rxjs/operators') was removed in v5. Use secondaries: " +
        `{ include: ['operators'] } on 'rxjs'. See ${MIGRATION_GUIDE}#secondaries.`
    );
  });

  // D6: only secondaries merges deeply; prune replaces, include and exclude union.
  it('merges secondaries of two .patch calls deeply', () => {
    const io = declaring().setFile(
      path.join(WS, 'node_modules/lib/package.json'),
      JSON.stringify({
        version: '1.0.0',
        exports: { '.': './index.js', './a': './a.js', './b': './b.js', './c': './c.js' },
      })
    );

    const shared = resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      withNativeFederation({
        shared: fromPackageJson(AUTO)
          .only(['lib'])
          .patch(['lib'], { secondaries: { prune: false, exclude: ['a'], include: ['b'] } })
          .patch(['lib'], { secondaries: { prune: true, exclude: ['c'] } }),
      }),
      WS
    );

    expect(shared['lib']!.secondaries).toEqual({
      prune: true,
      include: ['b'],
      exclude: ['a', 'c'],
    });
  });

  // D6, base cfg and glob: a later .patch keeps the base's glob and its excludes.
  it('merges a .patch into the base cfg secondaries, keeping glob', () => {
    const io = declaring()
      .setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({
          version: '1.0.0',
          exports: { '.': './index.js', './a': './a.js', './w/*': './w/*.js' },
        })
      )
      .setFile(path.join(WS, 'node_modules/lib/w/x.js'), '');

    const shared = resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      withNativeFederation({
        shared: fromPackageJson({ ...AUTO, secondaries: { glob: true, exclude: ['a'] } })
          .only(['lib'])
          .patch(['lib'], { secondaries: { prune: false } }),
      }),
      WS
    );

    expect(Object.keys(flattened(shared))).toEqual(['lib', 'lib/w/x']);
    expect(shared['lib']!.secondaries).toEqual({ prune: false, include: [], exclude: ['a'] });
  });

  it.each<[string, FederationConfig['shared']]>([
    ['an array', fromPackageJson({ secondaries: [] as never })],
    ['{ keepAll: true }', fromPackageJson({ secondaries: { keepAll: true } as never })],
    ['a string include', fromPackageJson({ secondaries: { include: 'locales/de' as never } })],
    [
      'a string patched over an object',
      fromPackageJson({ secondaries: { include: ['a'] } }).patch(['lib'], {
        secondaries: 'locales' as never,
      }),
    ],
    [
      'a string include patched over an array',
      fromPackageJson({ secondaries: { include: ['a'] } }).patch(['lib'], {
        secondaries: { include: 'b' as never },
      }),
    ],
  ])('throws for secondaries as %s, naming the package and the fields', (_, shared) => {
    expect(() => resolveAt(declaring(), { shared })).toThrow(
      /^Shared package '(lib|rxjs)' sets secondaries: .*; it takes \{ prune, glob, include, exclude \}/
    );
  });

  // Nothing is installed: an include is an explicit request, so it throws before any walk.
  it('throws for secondaries.include on a package that is not installed', () => {
    const shared = fromPackageJson(AUTO).patch(['lib'], { secondaries: { include: ['sub'] } });

    expect(() => resolveAt(declaring(), { shared })).toThrow(
      "secondaries.include of 'lib' names 'sub', which does not resolve: the package is not " +
        'installed. Install it, or remove the include.'
    );
  });

  // The record and its policy survive, so the prune can record what reaches the package.
  it.each([[['.']], [['*', '.']]])(
    'keeps the record of a package exclude: %j leaves without an entry point',
    exclude => {
      const io = declaring().setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '1.0.0', exports: { '.': './index.js' } })
      );

      const shared = resolveSharedConfig(
        { io, repo: createPackageJsonRepository(io) },
        withNativeFederation({
          shared: fromPackageJson(AUTO).only(['lib']).patch(['lib'], { secondaries: { exclude } }),
        }),
        WS
      );

      expect(shared['lib']).toMatchObject({
        entryPoints: {},
        secondaries: { prune: true, include: [], exclude },
      });
    }
  );

  // One record per package: its config and packageJson once, its entry points by specifier.
  it('holds the normalized shared by package, a custom key as a package of its own', () => {
    const packageJson = path.join(WS, 'node_modules/lib/package.json');
    const io = declaring()
      .setFile(
        packageJson,
        JSON.stringify({ version: '1.0.0', exports: { '.': './index.js', './a': './a.js' } })
      )
      .setFile(path.join(WS, 'vendor/env.js'), '');

    const shared = resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      withNativeFederation({
        shared: fromPackageJson(AUTO)
          .only(['lib'])
          .custom({ 'config/env': { entryPoint: 'vendor/env.js', version: '1.0.0' } }),
      }),
      WS
    );

    expect(shared).toEqual({
      lib: {
        ...AUTO,
        requiredVersion: '^1.0.0',
        build: 'default',
        platform: 'browser',
        version: '1.0.0',
        packageJson,
        secondaries: { prune: true, include: [], exclude: [] },
        entryPoints: { lib: {}, 'lib/a': {} },
      },
      'config/env': {
        ...AUTO,
        requiredVersion: '~1.0.0',
        build: 'default',
        platform: 'browser',
        version: '1.0.0',
        packageInfo: { entryPoint: path.join(WS, 'vendor/env.js'), version: '1.0.0', esm: false },
        secondaries: { prune: true, include: [], exclude: [] },
        entryPoints: { 'config/env': {} },
      },
    });
  });

  // One custom key and one package record under a name would be one specifier published twice.
  describe('a custom key next to the package records the skip leaves', () => {
    const rxjs = () =>
      declaring().setFile(
        path.join(WS, 'node_modules/rxjs/package.json'),
        JSON.stringify({ version: '7.0.0', exports: { '.': './i.js', './operators': './o.js' } })
      );
    const custom = { entryPoint: 'vendor/rxjs.js', version: '7.0.0' };
    const resolve = (io: MemoryIo, skip: string[], key: string) =>
      resolveSharedConfig(
        { io, repo: createPackageJsonRepository(io) },
        withNativeFederation({
          shared: fromPackageJson(AUTO)
            .only(['rxjs'])
            .custom({ [key]: custom }),
          skip,
        }),
        WS
      );

    // The skip names an entry point, so the rxjs record stays.
    it('throws for a key equal to or under a record the skip left', () => {
      expect(() => resolve(rxjs(), ['rxjs/operators'], 'rxjs')).toThrow(
        "shared.custom 'rxjs' is the shared package 'rxjs'"
      );
      expect(() => resolve(rxjs(), ['rxjs/operators'], 'rxjs/operators')).toThrow(
        "shared.custom 'rxjs/operators' is under the shared package 'rxjs'"
      );
    });

    // A skipped package keeps no record, its secondaries included; the skip names the key too.
    it('does not throw for a key the skip removes along with the package', () => {
      expect(resolve(rxjs(), ['rxjs'], 'rxjs')).toEqual({});
    });
  });

  // `exclude` alone keeps an emptied record; the skip drops it.
  it('drops a skipped package whose entry points exclude emptied', () => {
    const io = declaring().setFile(
      path.join(WS, 'node_modules/lib/package.json'),
      JSON.stringify({ version: '1.0.0', exports: { '.': './index.js' } })
    );
    const shared = resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      withNativeFederation({
        shared: fromPackageJson(AUTO)
          .only(['lib'])
          .patch(['lib'], { secondaries: { exclude: ['*'] } }),
        skip: ['lib'],
      }),
      WS
    );

    expect(shared).toEqual({});
  });

  it('lists the secondaries of a hand-written key too', () => {
    const io = declaring().setFile(
      path.join(WS, 'node_modules/lib/package.json'),
      JSON.stringify({ version: '1.0.0', exports: { '.': './index.js', './a': './a.js' } })
    );

    expect(Object.keys(resolveAt(io, { shared: { packages: { lib: {} } } }))).toEqual([
      'lib',
      'lib/a',
    ]);
  });
});
