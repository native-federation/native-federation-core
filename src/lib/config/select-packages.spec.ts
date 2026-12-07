import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import semver from 'semver';
import { PACKAGE_DEFAULTS, RUNTIME_PACKAGES, selectPackages } from './select-packages.js';
import { resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { fromPackageJson } from './from-package-json.js';
import { logger } from '../utils/logger.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type { DependencyConfig, PackagesOp } from '../domain/config/dependency-config.contract.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';

afterEach(() => vi.restoreAllMocks());

const WS = path.resolve('/ws');
const AUTO = { singleton: true, strictVersion: true, requiredVersion: 'auto' } as const;
const NO_SECONDARIES = { ...AUTO, includeSecondaries: false } as const;

// The recorded calls over a list of declared names, as normalize replays them.
const select = (ops: PackagesOp[], declared = ['a', 'b', 'c'], base: DependencyConfig = {}) =>
  selectPackages(
    { base, ops, projectPaths: ['.'] },
    { names: new Set(declared), files: ['/ws/package.json'] }
  );

const names = (ops: PackagesOp[], declared?: string[]) => [...select(ops, declared).keys()];

function workspace(
  dependencies: Record<string, string>,
  installed: Record<string, object> = {}
): MemoryIo {
  const io = createMemoryIo().setFile(
    path.join(WS, 'package.json'),
    JSON.stringify({ dependencies })
  );
  for (const [name, manifest] of Object.entries(installed)) {
    io.setFile(path.join(WS, 'node_modules', name, 'package.json'), JSON.stringify(manifest));
  }
  return io;
}

const resolve = (
  io: MemoryIo,
  shared: PackageJsonDependenciesBuilder,
  config: Omit<FederationConfig, 'shared'> = {}
) =>
  resolveSharedConfig(
    { io, repo: createPackageJsonRepository(io) },
    withNativeFederation({ ...config, shared }),
    WS
  ).shared;

describe('the calls, in the order written', () => {
  it('starts from every declared name but the runtime packages', () => {
    expect(names([], ['a', ...RUNTIME_PACKAGES, 'b'])).toEqual(['a', 'b']);
  });

  it('narrows with every .only', () => {
    expect(
      names([
        { kind: 'only', names: ['a', 'b'] },
        { kind: 'only', names: ['b', 'c'] },
      ])
    ).toEqual(['b']);
  });

  it('matches a name, what sits under it, and one *', () => {
    const declared = ['@angular/core', '@angular/common', '@angular-x/y', 'rxjs'];

    expect(names([{ kind: 'only', names: ['@angular'] }], declared)).toEqual([
      '@angular/core',
      '@angular/common',
    ]);
    expect(names([{ kind: 'only', names: ['@angular/*'] }], declared)).toEqual([
      '@angular/core',
      '@angular/common',
    ]);
    expect(names([{ kind: 'only', names: ['rxjs'] }], declared)).toEqual(['rxjs']);
  });

  it('removes with .skip', () => {
    expect(names([{ kind: 'skip', names: ['b'] }])).toEqual(['a', 'c']);
  });

  it('adds a name with .override, even one an earlier call removed', () => {
    expect(
      names([
        { kind: 'skip', names: ['a'] },
        { kind: 'override', packages: { a: {} } },
      ])
    ).toEqual(['b', 'c', 'a']);
  });

  it('removes an overridden name with a later .skip or .only', () => {
    const override: PackagesOp = { kind: 'override', packages: { a: {} } };

    expect(names([override, { kind: 'skip', names: ['a'] }])).toEqual(['b', 'c']);
    expect(names([override, { kind: 'only', names: ['b'] }])).toEqual(['b']);
  });

  it('re-adds a runtime package with .override', () => {
    expect(
      names([{ kind: 'override', packages: { 'es-module-shims': {} } }], ['a', 'es-module-shims'])
    ).toEqual(['a', 'es-module-shims']);
  });

  it('merges a .patch into the config the calls before it left', () => {
    const selected = select(
      [
        { kind: 'override', packages: { a: { singleton: false } } },
        { kind: 'patch', names: ['a', 'b'], cfg: { pool: 'p' } },
      ],
      ['a', 'b'],
      { singleton: true }
    );

    expect(selected.get('a')).toEqual({ ...PACKAGE_DEFAULTS, singleton: false, pool: 'p' });
    expect(selected.get('b')).toEqual({ ...PACKAGE_DEFAULTS, singleton: true, pool: 'p' });
  });

  it('starts an .override over, dropping what a .patch set before it', () => {
    const selected = select([
      { kind: 'patch', names: ['a'], cfg: { pool: 'p' } },
      { kind: 'override', packages: { a: { singleton: false } } },
    ]);

    expect(selected.get('a')).toEqual({ ...PACKAGE_DEFAULTS, singleton: false });
  });

  it('never lets .only or .patch add a name', () => {
    expect(
      names([
        { kind: 'skip', names: ['a'] },
        { kind: 'only', names: ['a', 'b'] },
        { kind: 'patch', names: ['a'], cfg: {} },
      ])
    ).toEqual(['b']);
  });

  it('throws for a recorded call it does not know, naming it', () => {
    expect(() => select([{ kind: 'teleport' } as unknown as PackagesOp])).toThrow(
      "records a call this core does not know, 'teleport'"
    );
  });
});

// Checked against what the package.json files declare, never against the current set.
describe('the name check', () => {
  const declared = ['a', 'p', '@angular/core', 'es-module-shims'];
  const run = (op: PackagesOp) => () => select([op], declared);

  it.each<[string, PackagesOp]>([
    ['.only()', { kind: 'only', names: ['a', 'ghost'] }],
    ['.patch()', { kind: 'patch', names: ['ghost/*'], cfg: {} }],
    ['.override()', { kind: 'override', packages: { ghost: {} } }],
  ])('throws for a name %s gives that matches no dependency', (where, op) => {
    expect(run(op)).toThrow(
      `${where} names '${where === '.patch()' ? 'ghost/*' : 'ghost'}', which the dependencies ` +
        'of /ws/package.json do not declare. Add it to those dependencies, or fix the name.'
    );
  });

  it('names every unknown name once', () => {
    expect(run({ kind: 'only', names: ['x', 'a', 'y'] })).toThrow(
      ".only() names 'x', 'y', which the dependencies of /ws/package.json do not declare. Add them"
    );
  });

  it('never checks .skip', () => {
    expect(run({ kind: 'skip', names: ['ghost'] })).not.toThrow();
  });

  it.each<[string, PackagesOp]>([
    ['a subpath through its package', { kind: 'only', names: ['p/sub'] }],
    ['a subpath .override key', { kind: 'override', packages: { 'p/sub': {} } }],
    ['a bare scope', { kind: 'only', names: ['@angular'] }],
    ['a wildcard', { kind: 'patch', names: ['@angular/*'], cfg: {} }],
    ['a runtime package', { kind: 'override', packages: { 'es-module-shims': {} } }],
  ])('accepts %s', (_, op) => {
    expect(run(op)).not.toThrow();
  });

  // .only and .skip name whole packages: the check reads 'p/sub' through 'p', but the match does
  // not, so 'p' is dropped. (b) makes a subpath here throw, naming secondaries.include/exclude.
  it('selects nothing for a subpath in .only', () => {
    expect(names([{ kind: 'only', names: ['p/sub'] }], ['a', 'p'])).toEqual([]);
  });

  it('accepts a name an earlier call removed', () => {
    expect(() =>
      select(
        [
          { kind: 'skip', names: ['a'] },
          { kind: 'patch', names: ['a'], cfg: {} },
          { kind: 'only', names: ['a', 'p'] },
        ],
        declared
      )
    ).not.toThrow();
  });

  it('checks an .override key as a package name, not a pattern', () => {
    expect(run({ kind: 'override', packages: { '@angular': {} } })).toThrow(
      ".override() names '@angular'"
    );
  });

  it('checks a hand-written key against the root package.json', () => {
    const io = workspace({ a: '^1.0.0' });
    const run = () =>
      resolveSharedConfig(
        { io, repo: createPackageJsonRepository(io) },
        withNativeFederation({ shared: { packages: { a: {}, 'a/sub': {}, ghost: {} } } }),
        WS
      ).shared;

    expect(run).toThrow(
      `shared.packages names 'ghost', which the dependencies of ${path.join(WS, 'package.json')}`
    );
  });

  it('names the missing root package.json for a hand-written key', () => {
    const io = createMemoryIo();
    const run = () =>
      resolveSharedConfig(
        { io, repo: createPackageJsonRepository(io) },
        withNativeFederation({ shared: { packages: { ghost: {} } } }),
        WS
      ).shared;

    expect(run).toThrow(
      `shared.packages names 'ghost', and a hand-written map reads its dependencies from ` +
        `${path.join(WS, 'package.json')}, which does not exist.`
    );
  });
});

describe('the defaults table', () => {
  const io = () => workspace({ a: '^1.0.0', b: '^2.0.0' });
  const strict = { singleton: true, strictVersion: true };

  it('fills the base cfg', () => {
    expect(resolve(io(), fromPackageJson({ singleton: false }))['a']).toMatchObject({
      singleton: false,
      strictVersion: true,
      requiredVersion: '^1.0.0',
      build: 'default',
    });
  });

  it('starts an .override over, without the base cfg', () => {
    const result = resolve(io(), fromPackageJson({ pool: 'p' }).override({ b: {} }));

    expect(result['b']).toMatchObject({ ...strict, requiredVersion: '^2.0.0' });
    expect(result['b']).not.toHaveProperty('pool');
  });

  it('fills a hand-written key', () => {
    const memory = io();
    const result = resolveSharedConfig(
      { io: memory, repo: createPackageJsonRepository(memory) },
      withNativeFederation({ shared: { packages: { a: { strictVersion: false } } } }),
      WS
    ).shared;

    expect(result['a']).toMatchObject({ singleton: true, strictVersion: false });
  });

  // A field set to undefined is unset, not a second default.
  it('keeps the default for a field set to undefined', () => {
    expect(
      resolve(io(), fromPackageJson({ singleton: undefined, requiredVersion: undefined }))['a']
    ).toMatchObject({ ...strict, requiredVersion: '^1.0.0' });
  });

  // One resolution for every entry, so an .override that repeats the base gives the same config.
  it('resolves a selected package as it resolves the same .override', () => {
    const base = { ...AUTO, includeSecondaries: false };

    expect(resolve(io(), fromPackageJson(base))['a']).toEqual(
      resolve(io(), fromPackageJson(base).override({ a: base }))['a']
    );
  });

  it('applies .patch and .override in the order written', () => {
    const io = workspace({ '@angular/core': '^20.0.0', '@angular/common': '^20.0.0' });
    const patchFirst = resolve(
      io,
      fromPackageJson()
        .patch(['@angular/*'], { pool: 'ng' })
        .override({ '@angular/core': { singleton: false } })
    );
    const overrideFirst = resolve(
      io,
      fromPackageJson()
        .override({ '@angular/core': { singleton: false } })
        .patch(['@angular/*'], { pool: 'ng' })
    );

    expect(patchFirst['@angular/core']).toMatchObject({ singleton: false });
    expect(patchFirst['@angular/core']).not.toHaveProperty('pool');
    expect(patchFirst['@angular/common']).toMatchObject({ singleton: true, pool: 'ng' });
    expect(overrideFirst['@angular/core']).toMatchObject({ singleton: false, pool: 'ng' });
  });
});

// The rows share-utils.spec.ts ran on shareAllCore, through normalize.
describe('versions and secondaries of what the calls select', () => {
  it('builds every declared package from the base, honouring .skip and .override', () => {
    const io = workspace({ mylib: '^1.2.3', skipme: '^2.0.0', overridden: '^3.0.0' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false })
        .skip(['skipme'])
        .override({
          overridden: { singleton: false, requiredVersion: '~3.1.0', includeSecondaries: false },
        })
    );

    expect(Object.keys(result).sort()).toEqual(['mylib', 'overridden']);
    expect(result['mylib']).toMatchObject({ singleton: true, requiredVersion: '^1.2.3' });
    expect(result['overridden']).toMatchObject({ singleton: false, requiredVersion: '~3.1.0' });
  });

  it('narrows the declared packages to those .only names', () => {
    const io = workspace({ '@org/a': '^1.0.0', '@org/b': '^1.0.0', rxjs: '^7.0.0', other: '1' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false }).only(['@org/*', 'rxjs'])
    );

    expect(Object.keys(result).sort()).toEqual(['@org/a', '@org/b', 'rxjs']);
  });

  it('keeps an .override written after the .only that dropped it', () => {
    const io = workspace({ mylib: '^1.2.3', overridden: '^3.0.0' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false })
        .only(['mylib'])
        .override({ overridden: { singleton: false, requiredVersion: '~3.1.0' } })
    );

    expect(Object.keys(result).sort()).toEqual(['mylib', 'overridden']);
  });

  it('changes nothing with a .patch of a name an earlier .only dropped', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = workspace({ mylib: '^1.2.3', other: '^1.0.0' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false })
        .only(['mylib'])
        .patch(['other'], { singleton: false })
    );

    expect(Object.keys(result)).toEqual(['mylib']);
  });

  it('patches a package in place', () => {
    const io = workspace({ mylib: '^1.2.3' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false }).patch(['mylib'], {
        singleton: false,
        strictVersion: true,
      })
    );

    expect(result['mylib']).toMatchObject({
      singleton: false,
      strictVersion: true,
      requiredVersion: '^1.2.3',
    });
  });

  it('patches every package a wildcard name matches', () => {
    const io = workspace({ '@angular/core': '^20.0.0', '@angular/common': '^20.0.0', rxjs: '7' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false }).patch(['@angular/*'], {
        pool: 'ng-core',
      })
    );

    expect(result['@angular/core']).toMatchObject({ pool: 'ng-core' });
    expect(result['@angular/common']).toMatchObject({ pool: 'ng-core' });
    expect(result['rxjs']!.pool).toBeUndefined();
  });

  it('merges overlapping patches in call order', () => {
    const io = workspace({ '@angular/core': '^20.0.0', '@angular/common': '^20.0.0' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false })
        .patch(['@angular/*'], { pool: 'ng-core', strictVersion: true })
        .patch(['@angular/core'], { strictVersion: false })
    );

    // The narrower, later patch overrides one field and keeps the rest of the wildcard patch.
    expect(result['@angular/core']).toMatchObject({ pool: 'ng-core', strictVersion: false });
    expect(result['@angular/common']).toMatchObject({ pool: 'ng-core', strictVersion: true });
  });

  it('merges a .patch into an .override written before it', () => {
    const io = workspace({ overridden: '^3.0.0' });

    const result = resolve(
      io,
      fromPackageJson({ singleton: true, includeSecondaries: false })
        .override({
          overridden: { singleton: false, requiredVersion: '~3.1.0', includeSecondaries: false },
        })
        .patch(['overridden'], { strictVersion: true })
    );

    expect(result['overridden']).toMatchObject({
      singleton: false,
      strictVersion: true,
      requiredVersion: '~3.1.0',
    });
  });

  // An override key used to act as a name prefix, so `react` also removed `react-dom`.
  describe('an override names one package', () => {
    const reactDeps = () =>
      workspace({ react: '^19.0.0', 'react-dom': '^19.0.0', 'react-router': '^7.0.0' });
    const reactOverride = {
      react: { singleton: false, requiredVersion: '~19.1.0', includeSecondaries: false },
    };

    it('keeps packages whose name starts with the override key', () => {
      const result = resolve(
        reactDeps(),
        fromPackageJson({ singleton: true, includeSecondaries: false }).override(reactOverride)
      );

      expect(Object.keys(result).sort()).toEqual(['react', 'react-dom', 'react-router']);
      expect(result['react']).toMatchObject({ singleton: false, requiredVersion: '~19.1.0' });
      expect(result['react-dom']).toMatchObject({ singleton: true, requiredVersion: '^19.0.0' });
      expect(result['react-router']).toMatchObject({ singleton: true, requiredVersion: '^7.0.0' });
    });

    it('keeps a scoped package that extends the override key', () => {
      const io = workspace({ '@scope/pkg': '^1.0.0', '@scope/pkg-extra': '^1.0.0' });

      const result = resolve(
        io,
        fromPackageJson({ singleton: true, includeSecondaries: false }).override({
          '@scope/pkg': { singleton: false, includeSecondaries: false },
        })
      );

      expect(Object.keys(result).sort()).toEqual(['@scope/pkg', '@scope/pkg-extra']);
      expect(result['@scope/pkg-extra']).toMatchObject({ singleton: true });
    });

    it('applies a patch to a package whose name starts with the override key', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolve(
        reactDeps(),
        fromPackageJson({ singleton: true, includeSecondaries: false })
          .override(reactOverride)
          .patch(['react-dom'], { strictVersion: true })
      );

      expect(result['react-dom']).toMatchObject({ singleton: true, strictVersion: true });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('an .override', () => {
    it('resolves a requiredVersion of "auto" from the declared range', () => {
      const io = workspace({ mylib: '^1.2.3' });

      const result = resolve(
        io,
        fromPackageJson(AUTO)
          .only(['mylib'])
          .override({
            mylib: { singleton: true, requiredVersion: 'auto', includeSecondaries: false },
          })
      );

      expect(result['mylib']).toMatchObject({
        singleton: true,
        requiredVersion: '^1.2.3',
        version: '1.2.3',
      });
    });

    it('lists the secondary entry points of the installed package', () => {
      const io = workspace(
        { mylib: '^1.0.0' },
        {
          mylib: {
            version: '1.2.3',
            type: 'module',
            exports: { '.': './index.js', './sub': { default: './sub/index.js' } },
          },
        }
      );

      const result = resolve(
        io,
        fromPackageJson(AUTO)
          .only(['mylib'])
          .override({ mylib: { singleton: true, requiredVersion: '^1.0.0' } })
      );

      expect(Object.keys(result)).toEqual(['mylib', 'mylib/sub']);
    });

    it('keeps the package when it is not installed', () => {
      const io = workspace({ mylib: '^1.0.0' });

      const result = resolve(
        io,
        fromPackageJson(AUTO)
          .only(['mylib'])
          .override({ mylib: { singleton: true, requiredVersion: '^1.0.0' } })
      );

      expect(Object.keys(result)).toEqual(['mylib']);
    });

    // core#233: shareAngularLocales shared '@angular/common/locales/nl' as a sub-path key.
    it.each(['mylib', '@org/lib'])('lists no secondaries under a %s/sub key', name => {
      const io = workspace(
        { [name]: '^1.0.0' },
        {
          [name]: {
            version: '1.2.3',
            type: 'module',
            exports: { '.': './index.js', './sub': { default: './sub/index.js' } },
          },
        }
      );
      const key = `${name}/sub`;

      const result = resolve(
        io,
        fromPackageJson(AUTO)
          .only([key])
          .override({ [key]: { requiredVersion: '^1.0.0', includeSecondaries: true } })
      );

      expect(Object.keys(result)).toEqual([key]);
    });

    const overrideRange = (
      declared: string,
      requiredVersion: DependencyConfig['requiredVersion']
    ) =>
      resolve(
        workspace({ mylib: declared }),
        fromPackageJson(AUTO)
          .only(['mylib'])
          .override({ mylib: { singleton: true, requiredVersion, includeSecondaries: false } })
      )['mylib']!;

    it('applies a caret range to an exact declared version', () => {
      expect(overrideRange('1.2.3', { range: '^' })).toMatchObject({
        requiredVersion: '^1.2.3',
        version: '1.2.3',
      });
    });

    it('applies a tilde range to an exact declared version', () => {
      expect(overrideRange('1.2.3', { range: '~' })).toMatchObject({
        requiredVersion: '~1.2.3',
        version: '1.2.3',
      });
    });

    it('maps minor to caret and patch to tilde', () => {
      expect(overrideRange('1.2.3', { range: 'minor' }).requiredVersion).toBe('^1.2.3');
      expect(overrideRange('1.2.3', { range: 'patch' }).requiredVersion).toBe('~1.2.3');
    });

    it('replaces the prefix of a declared range', () => {
      expect(overrideRange('^1.2.3', { range: '~' }).requiredVersion).toBe('~1.2.3');
    });

    // Same regex as the mapping path: a dash inside the prerelease tag must not defeat it.
    it('applies the range over a prerelease with build metadata', () => {
      expect(overrideRange('1.0.0-beta.1+sha', { range: '^' }).requiredVersion).toBe(
        '^1.0.0-beta.1+sha'
      );
    });

    it('leaves a complex range alone', () => {
      expect(overrideRange('>=1.0.0 <2.0.0', { range: '^' }).requiredVersion).toBe(
        '>=1.0.0 <2.0.0'
      );
    });
  });
});

// The orchestrator cannot parse a protocol value or a dist-tag, so these publish a range on the
// installed version instead.
describe('a declared value that is not a semver range', () => {
  const fromBase = (
    dependencies: Record<string, string>,
    installed: Record<string, object>,
    requiredVersion?: DependencyConfig['requiredVersion']
  ) =>
    resolve(
      workspace(dependencies, installed),
      fromPackageJson({ singleton: true, includeSecondaries: false, requiredVersion })
    )['mylib']!;

  const fromOverride = (
    dependencies: Record<string, string>,
    installed: Record<string, object>,
    requiredVersion: DependencyConfig['requiredVersion']
  ) =>
    resolve(
      workspace(dependencies, installed),
      fromPackageJson(AUTO)
        .only(['mylib'])
        .override({ mylib: { ...NO_SECONDARIES, requiredVersion } })
    )['mylib']!;

  it.each(['catalog:', 'workspace:^1.2.0', 'npm:other@^1.0.0', 'file:../lib', 'latest'])(
    'publishes ~ on the installed version, floored, for %s',
    declared => {
      const { requiredVersion } = fromBase({ mylib: declared }, { mylib: { version: '17.3.5' } });

      expect(requiredVersion).toBe('~17.3.0');
      expect(semver.satisfies('17.3.5', requiredVersion)).toBe(true);
    }
  );

  // ~18.0.0 would not admit 18.0.0-rc.1 itself, nor another copy at rc.2.
  it('keeps the tag of an installed prerelease', () => {
    const { requiredVersion } = fromBase(
      { mylib: 'catalog:' },
      { mylib: { version: '18.0.0-rc.1' } }
    );

    expect(requiredVersion).toBe('~18.0.0-rc.1');
    expect(semver.satisfies('18.0.0-rc.1', requiredVersion)).toBe(true);
  });

  it('publishes ~ on the installed version, floored, through an .override', () => {
    expect(
      fromOverride({ mylib: 'catalog:' }, { mylib: { version: '17.3.5' } }, 'auto').requiredVersion
    ).toBe('~17.3.0');
  });

  it('applies { range } to the installed version, without the floor', () => {
    const dependencies = { mylib: 'workspace:^1.2.0' };
    const installed = { mylib: { version: '1.4.2' } };

    expect(fromBase(dependencies, installed, { range: '^' }).requiredVersion).toBe('^1.4.2');
    expect(fromOverride(dependencies, installed, { range: '^' }).requiredVersion).toBe('^1.4.2');
  });

  it('copies a semver range unchanged', () => {
    expect(fromBase({ mylib: '^17.0.0' }, { mylib: { version: '17.3.5' } }).requiredVersion).toBe(
      '^17.0.0'
    );
  });

  it.each([
    ['nothing is installed', {}],
    // common for a workspace:* link
    ['the installed package.json has no version', { mylib: { name: 'mylib' } }],
  ])('keeps the declared value when %s', (_label, installed) => {
    expect(fromBase({ mylib: 'workspace:*' }, installed).requiredVersion).toBe('workspace:*');
  });

  it('applies { range } to an explicit version instead of the installed one', () => {
    expect(
      fromBase(
        { mylib: 'catalog:' },
        { mylib: { version: '17.3.5' } },
        { range: '^', version: '2.0.0' }
      ).requiredVersion
    ).toBe('^2.0.0');
  });

  it('leaves a requiredVersion the user wrote untouched', () => {
    expect(
      fromBase({ mylib: 'catalog:' }, { mylib: { version: '17.3.5' } }, '^17.1.0').requiredVersion
    ).toBe('^17.1.0');
  });
});
