import { afterEach, describe, expect, it, vi } from 'vitest';
import { dropExternalDeclarations, dropExternalPackages } from './drop-external-declarations.js';
import { logger } from '../utils/logger.js';
import { clustered, flattened, type FlatEntry } from './__test-helpers__/shared-packages.js';

const shared = (...names: string[]) =>
  clustered(Object.fromEntries(names.map(name => [name, {} as FlatEntry])));

describe('dropExternalDeclarations', () => {
  afterEach(() => vi.restoreAllMocks());

  // Normalize drops the declared packages before it looks any up.
  it('drops a declared package an external covers, naming .skip()', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = dropExternalPackages(['rxjs', '@host/*'], {
      rxjs: {},
      'rxjs-extra': {},
      '@host/sdk': {},
      tslib: {},
    });

    expect(Object.keys(result)).toEqual(['rxjs-extra', 'tslib']);
    expect(warn.mock.calls).toEqual([
      [
        "'rxjs' is declared in shared but matches the external 'rxjs'; externals win, so it is not built or published. To silence this, leave 'rxjs' out of shared, e.g. with fromPackageJson(...).skip(['rxjs']).",
      ],
      [
        "'@host/sdk' is declared in shared but matches the external '@host/*'; externals win, so it is not built or published. To silence this, leave '@host/sdk' out of shared, e.g. with fromPackageJson(...).skip(['@host/sdk']).",
      ],
    ]);
  });

  // `.skip` takes whole packages, so a subpath alone is excluded instead.
  it('names an exclude for a subpath the externals cover without its package', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = dropExternalDeclarations(['lib/sub'])({
      shared: shared('lib', 'lib/sub'),
      sharedMappings: {},
    });

    expect(Object.keys(flattened(result.shared))).toEqual(['lib']);
    expect(warn.mock.calls).toEqual([
      [
        "'lib/sub' is declared in shared but matches the external 'lib/sub'; externals win, so it is not built or published. To silence this, exclude it with secondaries: { exclude: ['lib/sub'] } on 'lib'.",
      ],
    ]);
  });

  // A reached package that publishes nothing keeps its record, so the bundler leaves its name bare.
  it('keeps a package without an entry point, unless the externals cover its name', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const empty = { ...shared('lib')['lib']!, entryPoints: {} };
    const dropping = (...externals: string[]) =>
      dropExternalDeclarations(externals)({ shared: { lib: empty }, sharedMappings: {} }).shared;

    expect(dropping('other')).toEqual({ lib: empty });
    expect(dropping('lib')).toEqual({});
  });

  // `.skip()` never removes a custom key: the calls run before `.custom()` adds it.
  it('names .custom() for a custom key, never .skip()', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = dropExternalDeclarations(['vendor/x'])({
      shared: clustered({
        // A custom key is a package of its own, also with a slash.
        'vendor/x': {
          packageName: 'vendor/x',
          custom: { file: '/ws/vendor/x.js', esm: true },
        } as FlatEntry,
      }),
      sharedMappings: {},
    });

    expect(flattened(result.shared)).toEqual({});
    expect(warn.mock.calls).toEqual([
      [
        "'vendor/x' is declared in shared but matches the external 'vendor/x'; externals win, so it is not built or published. To silence this, remove it from .custom(), or from shared.custom in a hand-written map.",
      ],
    ]);
  });

  it('drops a mapping a wildcard external matches, wildcard keys included', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = dropExternalDeclarations(['@org/*'])({
      shared: {},
      sharedMappings: {
        '@org/auth': '/ws/libs/auth/index.ts',
        '@org/ui/*': '/ws/libs/ui/*',
        '@other/ui': '/ws/libs/other/index.ts',
      },
    });

    expect(result.sharedMappings).toEqual({ '@other/ui': '/ws/libs/other/index.ts' });
    expect(warn).toHaveBeenCalledWith(
      "'@org/auth' is declared in sharedMappings but matches the external '@org/*'; externals win, so it is not built or published. To silence this, leave it out of sharedMappings: skip its paths key or entry, or exclude it in its package's secondaries."
    );
  });

  // A wildcard key an exact external sits under is kept: only its expansion can tell.
  it('keeps a wildcard mapping key an exact external only partly covers', () => {
    const result = dropExternalDeclarations(['@org/auth'])({
      shared: {},
      sharedMappings: { '@org/*': '/ws/libs/*' },
    });

    expect(result.sharedMappings).toEqual({ '@org/*': '/ws/libs/*' });
  });

  it('warns once per name across calls', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const drop = dropExternalDeclarations(['@org/auth']);

    drop({ shared: {}, sharedMappings: { '@org/auth': '/ws/libs/auth/index.ts' } });
    drop({ shared: {}, sharedMappings: { '@org/auth': '/ws/libs/auth/index.ts' } });

    expect(warn).toHaveBeenCalledTimes(1);
  });
});
