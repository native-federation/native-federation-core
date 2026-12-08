import { afterEach, describe, expect, it, vi } from 'vitest';
import { dropExternalDeclarations } from './drop-external-declarations.js';
import { logger } from '../utils/logger.js';
import { clustered, flattened, type FlatEntry } from './__test-helpers__/shared-packages.js';

const shared = (...names: string[]) =>
  clustered(Object.fromEntries(names.map(name => [name, {} as FlatEntry])));

describe('dropExternalDeclarations', () => {
  afterEach(() => vi.restoreAllMocks());

  it('drops an exact match and a subpath of an external, keeping the rest', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = dropExternalDeclarations(['rxjs'])({
      shared: shared('rxjs', 'rxjs/operators', 'rxjs-extra', 'tslib'),
      sharedMappings: {},
    });

    expect(Object.keys(flattened(result.shared))).toEqual(['rxjs-extra', 'tslib']);
    expect(warn).toHaveBeenCalledWith(
      "'rxjs/operators' is declared in shared but matches the external 'rxjs'; externals win, so it is not built or published. To silence this, leave it out with fromPackageJson(...).skip(['rxjs'])."
    );
    expect(warn).toHaveBeenCalledTimes(2);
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
        "'lib/sub' is declared in shared but matches the external 'lib/sub'; externals win, so it is not built or published. To silence this, exclude it with fromPackageJson(...).patch(['lib'], { secondaries: { exclude: ['sub'] } }).",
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
      "'@org/auth' is declared in sharedMappings but matches the external '@org/*'; externals win, so it is not built or published. To silence this, leave it out with fromTsConfig(...).skip(['@org/auth'])."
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
    const drop = dropExternalDeclarations(['host-sdk']);

    drop({ shared: shared('host-sdk'), sharedMappings: {} });
    drop({ shared: shared('host-sdk'), sharedMappings: {} });

    expect(warn).toHaveBeenCalledTimes(1);
  });
});
