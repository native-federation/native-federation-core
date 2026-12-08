import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import semver from 'semver';
import { readShared, resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { logger } from '../utils/logger.js';
import { flattened } from './__test-helpers__/shared-packages.js';
import { helpersFor, type ConfigHelpers } from './__test-helpers__/config-helpers.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type {
  DependencyConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';

afterEach(() => vi.restoreAllMocks());

const WS = path.resolve('/ws');
const AUTO = { singleton: true, strictVersion: true, requiredVersion: 'auto' } as const;
const NO_SECONDARIES = { ...AUTO } as const;

// Every dependency is installed at 1.0.0 unless `installed` says otherwise or leaves it out (null).
function workspace(
  dependencies: Record<string, string>,
  installed: Record<string, object | null> = {}
): MemoryIo {
  const io = createMemoryIo().setFile(
    path.join(WS, 'package.json'),
    JSON.stringify({ dependencies })
  );
  const manifests = {
    ...Object.fromEntries(Object.keys(dependencies).map(name => [name, { version: '1.0.0' }])),
    ...installed,
  };
  for (const [name, manifest] of Object.entries(manifests)) {
    if (!manifest) continue;
    io.setFile(path.join(WS, 'node_modules', name, 'package.json'), JSON.stringify(manifest));
  }
  return io;
}

const resolve = async (
  io: MemoryIo,
  shared: (h: ConfigHelpers) => PackageJsonDependenciesBuilder | SharedDependenciesConfig,
  config: Omit<FederationConfig, 'shared'> = {}
) => {
  const declared = withNativeFederation({ ...config, shared: shared(helpersFor(io)) });
  return flattened(
    resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      { ...declared, shared: await readShared(declared.shared, { workspaceRoot: WS }) },
      WS,
      []
    )
  );
};

describe('the defaults table', () => {
  const io = () => workspace({ a: '^1.0.0', b: '^2.0.0' });
  const strict = { singleton: true, strictVersion: true };

  it('fills the base cfg', async () => {
    expect(
      (await resolve(io(), h => h.fromPackageJson('package.json', { singleton: false })))['a']
    ).toMatchObject({
      singleton: false,
      strictVersion: true,
      requiredVersion: '^1.0.0',
      build: 'default',
    });
  });

  it('starts an .override over, without the base cfg', async () => {
    const result = await resolve(io(), h =>
      h.fromPackageJson('package.json', { pool: 'p' }).override({ b: {} })
    );

    expect(result['b']).toMatchObject({ ...strict, requiredVersion: '^2.0.0' });
    expect(result['b']).not.toHaveProperty('pool');
  });

  it('fills a hand-written key', async () => {
    const result = await resolve(io(), () => ({ packages: { a: { strictVersion: false } } }));

    expect(result['a']).toMatchObject({ singleton: true, strictVersion: false });
  });

  // A field set to undefined is unset, not a second default.
  it('keeps the default for a field set to undefined', async () => {
    expect(
      (
        await resolve(io(), h =>
          h.fromPackageJson('package.json', { singleton: undefined, requiredVersion: undefined })
        )
      )['a']
    ).toMatchObject({ ...strict, requiredVersion: '^1.0.0' });
  });

  // One resolution for every entry, so an .override that repeats the base gives the same config.
  it('resolves a selected package as it resolves the same .override', async () => {
    const base = { ...AUTO };

    expect((await resolve(io(), h => h.fromPackageJson('package.json', base)))['a']).toEqual(
      (await resolve(io(), h => h.fromPackageJson('package.json', base).override({ a: base })))['a']
    );
  });

  it('applies .patch and .override in the order written', async () => {
    const io = workspace({ '@angular/core': '^20.0.0', '@angular/common': '^20.0.0' });
    const patchFirst = await resolve(io, h =>
      h
        .fromPackageJson('package.json')
        .patch(['@angular'], { pool: 'ng' })
        .override({ '@angular/core': { singleton: false } })
    );
    const overrideFirst = await resolve(io, h =>
      h
        .fromPackageJson('package.json')
        .override({ '@angular/core': { singleton: false } })
        .patch(['@angular'], { pool: 'ng' })
    );

    expect(patchFirst['@angular/core']).toMatchObject({ singleton: false });
    expect(patchFirst['@angular/core']).not.toHaveProperty('pool');
    expect(patchFirst['@angular/common']).toMatchObject({ singleton: true, pool: 'ng' });
    expect(overrideFirst['@angular/core']).toMatchObject({ singleton: false, pool: 'ng' });
  });
});

// The rows share-utils.spec.ts ran on shareAllCore, through normalize.
describe('versions and secondaries of what the calls select', () => {
  it('builds every declared package from the base, honouring .skip and .override', async () => {
    const io = workspace({ mylib: '^1.2.3', skipme: '^2.0.0', overridden: '^3.0.0' });

    const result = await resolve(io, h =>
      h
        .fromPackageJson('package.json', { singleton: true })
        .skip(['skipme'])
        .override({
          overridden: { singleton: false, requiredVersion: '~3.1.0' },
        })
    );

    expect(Object.keys(result).sort()).toEqual(['mylib', 'overridden']);
    expect(result['mylib']).toMatchObject({ singleton: true, requiredVersion: '^1.2.3' });
    expect(result['overridden']).toMatchObject({ singleton: false, requiredVersion: '~3.1.0' });
  });

  it('narrows the declared packages to those .only names', async () => {
    const io = workspace({ '@org/a': '^1.0.0', '@org/b': '^1.0.0', rxjs: '^7.0.0', other: '1' });

    const result = await resolve(io, h =>
      h.fromPackageJson('package.json', { singleton: true }).only(['@org', 'rxjs'])
    );

    expect(Object.keys(result).sort()).toEqual(['@org/a', '@org/b', 'rxjs']);
  });

  it('keeps an .override written after the .only that dropped it', async () => {
    const io = workspace({ mylib: '^1.2.3', overridden: '^3.0.0' });

    const result = await resolve(io, h =>
      h
        .fromPackageJson('package.json', { singleton: true })
        .only(['mylib'])
        .override({ overridden: { singleton: false, requiredVersion: '~3.1.0' } })
    );

    expect(Object.keys(result).sort()).toEqual(['mylib', 'overridden']);
  });

  it('changes nothing with a .patch of a name an earlier .only dropped', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = workspace({ mylib: '^1.2.3', other: '^1.0.0' });

    const result = await resolve(io, h =>
      h
        .fromPackageJson('package.json', { singleton: true })
        .only(['mylib'])
        .patch(['other'], { singleton: false })
    );

    expect(Object.keys(result)).toEqual(['mylib']);
  });

  it('patches a package in place', async () => {
    const io = workspace({ mylib: '^1.2.3' });

    const result = await resolve(io, h =>
      h.fromPackageJson('package.json', { singleton: true }).patch(['mylib'], {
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

  it('patches every package under a scope name', async () => {
    const io = workspace({ '@angular/core': '^20.0.0', '@angular/common': '^20.0.0', rxjs: '7' });

    const result = await resolve(io, h =>
      h.fromPackageJson('package.json', { singleton: true }).patch(['@angular'], {
        pool: 'ng-core',
      })
    );

    expect(result['@angular/core']).toMatchObject({ pool: 'ng-core' });
    expect(result['@angular/common']).toMatchObject({ pool: 'ng-core' });
    expect(result['rxjs']!.pool).toBeUndefined();
  });

  it('merges overlapping patches in call order', async () => {
    const io = workspace({ '@angular/core': '^20.0.0', '@angular/common': '^20.0.0' });

    const result = await resolve(io, h =>
      h
        .fromPackageJson('package.json', { singleton: true })
        .patch(['@angular'], { pool: 'ng-core', strictVersion: true })
        .patch(['@angular/core'], { strictVersion: false })
    );

    // The narrower, later patch overrides one field and keeps the rest of the scope's patch.
    expect(result['@angular/core']).toMatchObject({ pool: 'ng-core', strictVersion: false });
    expect(result['@angular/common']).toMatchObject({ pool: 'ng-core', strictVersion: true });
  });

  it('merges a .patch into an .override written before it', async () => {
    const io = workspace({ overridden: '^3.0.0' });

    const result = await resolve(io, h =>
      h
        .fromPackageJson('package.json', { singleton: true })
        .override({
          overridden: { singleton: false, requiredVersion: '~3.1.0' },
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
      react: { singleton: false, requiredVersion: '~19.1.0' },
    };

    it('keeps packages whose name starts with the override key', async () => {
      const result = await resolve(reactDeps(), h =>
        h.fromPackageJson('package.json', { singleton: true }).override(reactOverride)
      );

      expect(Object.keys(result).sort()).toEqual(['react', 'react-dom', 'react-router']);
      expect(result['react']).toMatchObject({ singleton: false, requiredVersion: '~19.1.0' });
      expect(result['react-dom']).toMatchObject({ singleton: true, requiredVersion: '^19.0.0' });
      expect(result['react-router']).toMatchObject({ singleton: true, requiredVersion: '^7.0.0' });
    });

    it('keeps a scoped package that extends the override key', async () => {
      const io = workspace({ '@scope/pkg': '^1.0.0', '@scope/pkg-extra': '^1.0.0' });

      const result = await resolve(io, h =>
        h.fromPackageJson('package.json', { singleton: true }).override({
          '@scope/pkg': { singleton: false },
        })
      );

      expect(Object.keys(result).sort()).toEqual(['@scope/pkg', '@scope/pkg-extra']);
      expect(result['@scope/pkg-extra']).toMatchObject({ singleton: true });
    });

    it('applies a patch to a package whose name starts with the override key', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = await resolve(reactDeps(), h =>
        h
          .fromPackageJson('package.json', { singleton: true })
          .override(reactOverride)
          .patch(['react-dom'], { strictVersion: true })
      );

      expect(result['react-dom']).toMatchObject({ singleton: true, strictVersion: true });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('an .override', () => {
    it('resolves a requiredVersion of "auto" from the declared range', async () => {
      const io = workspace({ mylib: '^1.2.3' });

      const result = await resolve(io, h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['mylib'])
          .override({
            mylib: { singleton: true, requiredVersion: 'auto' },
          })
      );

      expect(result['mylib']).toMatchObject({
        singleton: true,
        requiredVersion: '^1.2.3',
        version: '1.2.3',
      });
    });

    it('lists the secondary entry points of the installed package', async () => {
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

      const result = await resolve(io, h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['mylib'])
          .override({ mylib: { singleton: true, requiredVersion: '^1.0.0' } })
      );

      expect(Object.keys(result)).toEqual(['mylib', 'mylib/sub']);
    });

    it('throws when the package is not installed (D54)', async () => {
      const io = workspace({ mylib: '^1.0.0' }, { mylib: null });

      const result = resolve(io, h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['mylib'])
          .override({ mylib: { singleton: true, requiredVersion: '^1.0.0' } })
      );

      await expect(result).rejects.toThrow(`Could not resolve 'mylib' from ${WS}.`);
    });

    // core#233: shareAngularLocales shared '@angular/common/locales/nl' as a subpath key.
    it.each(['mylib', '@org/lib'])(
      'throws for a %s/sub key, naming secondaries.include',
      async name => {
        const io = workspace({ [name]: '^1.0.0' });

        const run = () =>
          resolve(io, h =>
            h
              .fromPackageJson('package.json', AUTO)
              .override({ [`${name}/sub`]: { requiredVersion: '^1.0.0' } })
          );

        await expect(run()).rejects.toThrow(
          `A subpath in .override() ('${name}/sub') was removed in v5. Use secondaries: ` +
            `{ include: ['sub'] } on '${name}'. See ${MIGRATION_GUIDE}#secondaries.`
        );
      }
    );

    const overrideRange = async (
      declared: string,
      requiredVersion: DependencyConfig['requiredVersion']
    ) =>
      (
        await resolve(workspace({ mylib: declared }), h =>
          h
            .fromPackageJson('package.json', AUTO)
            .only(['mylib'])
            .override({ mylib: { singleton: true, requiredVersion } })
        )
      )['mylib']!;

    it('applies a caret range to an exact declared version', async () => {
      expect(await overrideRange('1.2.3', { range: '^' })).toMatchObject({
        requiredVersion: '^1.2.3',
        version: '1.2.3',
      });
    });

    it('applies a tilde range to an exact declared version', async () => {
      expect(await overrideRange('1.2.3', { range: '~' })).toMatchObject({
        requiredVersion: '~1.2.3',
        version: '1.2.3',
      });
    });

    it('maps minor to caret and patch to tilde', async () => {
      expect((await overrideRange('1.2.3', { range: 'minor' })).requiredVersion).toBe('^1.2.3');
      expect((await overrideRange('1.2.3', { range: 'patch' })).requiredVersion).toBe('~1.2.3');
    });

    it('replaces the prefix of a declared range', async () => {
      expect((await overrideRange('^1.2.3', { range: '~' })).requiredVersion).toBe('~1.2.3');
    });

    // Same regex as the mapping path: a dash inside the prerelease tag must not defeat it.
    it('applies the range over a prerelease with build metadata', async () => {
      expect((await overrideRange('1.0.0-beta.1+sha', { range: '^' })).requiredVersion).toBe(
        '^1.0.0-beta.1+sha'
      );
    });

    it('leaves a complex range alone', async () => {
      expect((await overrideRange('>=1.0.0 <2.0.0', { range: '^' })).requiredVersion).toBe(
        '>=1.0.0 <2.0.0'
      );
    });
  });
});

// The orchestrator cannot parse a protocol value or a dist-tag, so these publish a range on the
// installed version instead.
describe('a declared value that is not a semver range', () => {
  const fromBase = async (
    dependencies: Record<string, string>,
    installed: Record<string, object | null>,
    requiredVersion?: DependencyConfig['requiredVersion']
  ) =>
    (
      await resolve(workspace(dependencies, installed), h =>
        h.fromPackageJson('package.json', { singleton: true, requiredVersion })
      )
    )['mylib']!;

  const fromOverride = async (
    dependencies: Record<string, string>,
    installed: Record<string, object>,
    requiredVersion: DependencyConfig['requiredVersion']
  ) =>
    (
      await resolve(workspace(dependencies, installed), h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['mylib'])
          .override({ mylib: { ...NO_SECONDARIES, requiredVersion } })
      )
    )['mylib']!;

  it.each(['catalog:', 'workspace:^1.2.0', 'npm:other@^1.0.0', 'file:../lib', 'latest'])(
    'publishes ~ on the installed version, floored, for %s',
    async declared => {
      const { requiredVersion } = await fromBase(
        { mylib: declared },
        { mylib: { version: '17.3.5' } }
      );

      expect(requiredVersion).toBe('~17.3.0');
      expect(semver.satisfies('17.3.5', requiredVersion)).toBe(true);
    }
  );

  // ~18.0.0 would not admit 18.0.0-rc.1 itself, nor another copy at rc.2.
  it('keeps the tag of an installed prerelease', async () => {
    const { requiredVersion } = await fromBase(
      { mylib: 'catalog:' },
      { mylib: { version: '18.0.0-rc.1' } }
    );

    expect(requiredVersion).toBe('~18.0.0-rc.1');
    expect(semver.satisfies('18.0.0-rc.1', requiredVersion)).toBe(true);
  });

  it('publishes ~ on the installed version, floored, through an .override', async () => {
    expect(
      (await fromOverride({ mylib: 'catalog:' }, { mylib: { version: '17.3.5' } }, 'auto'))
        .requiredVersion
    ).toBe('~17.3.0');
  });

  it('applies { range } to the installed version, without the floor', async () => {
    const dependencies = { mylib: 'workspace:^1.2.0' };
    const installed = { mylib: { version: '1.4.2' } };

    expect((await fromBase(dependencies, installed, { range: '^' })).requiredVersion).toBe(
      '^1.4.2'
    );
    expect((await fromOverride(dependencies, installed, { range: '^' })).requiredVersion).toBe(
      '^1.4.2'
    );
  });

  it('copies a semver range unchanged', async () => {
    expect(
      (await fromBase({ mylib: '^17.0.0' }, { mylib: { version: '17.3.5' } })).requiredVersion
    ).toBe('^17.0.0');
  });

  // Common for a workspace:* link.
  it('keeps the declared value when the installed package.json has no version', async () => {
    expect(
      (await fromBase({ mylib: 'workspace:*' }, { mylib: { name: 'mylib' } })).requiredVersion
    ).toBe('workspace:*');
  });

  // D54: every key is looked up from the workspace root.
  it('throws when nothing is installed', async () => {
    await expect(fromBase({ mylib: 'workspace:*' }, { mylib: null })).rejects.toThrow(
      `Could not resolve 'mylib' from ${WS}.`
    );
  });

  it('applies { range } to an explicit version instead of the installed one', async () => {
    expect(
      (
        await fromBase(
          { mylib: 'catalog:' },
          { mylib: { version: '17.3.5' } },
          { range: '^', version: '2.0.0' }
        )
      ).requiredVersion
    ).toBe('^2.0.0');
  });

  it('leaves a requiredVersion the user wrote untouched', async () => {
    expect(
      (await fromBase({ mylib: 'catalog:' }, { mylib: { version: '17.3.5' } }, '^17.1.0'))
        .requiredVersion
    ).toBe('^17.1.0');
  });
});
