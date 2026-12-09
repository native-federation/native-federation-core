import { afterEach, describe, expect, it, vi } from 'vitest';
import { dropMappedShared } from './drop-mapped-shared.js';
import { mappingEntryOf } from './select-mappings.js';
import { logger } from '../utils/logger.js';
import { clustered, flattened, type FlatEntry } from './__test-helpers__/shared-packages.js';
import type { MappingPackageConfig } from '../domain/config/federation-config.contract.js';

const shared = (...names: string[]) =>
  clustered(Object.fromEntries(names.map(name => [name, {} as FlatEntry])));

const PACKAGES: Record<string, MappingPackageConfig> = {
  '@org/sdk': { entries: { '@org/sdk': 'libs/sdk/index.ts' } },
  '@org/ui': { entries: { '@org/ui/button': 'libs/ui/button/index.ts' } },
  '@org/*': {
    entries: { '@org/*': 'libs/*/index.ts' },
    secondaries: { exclude: ['@org/legacy'] },
  },
};

const drop = () => dropMappedShared(mappingEntryOf(PACKAGES));
const mappings = (...names: string[]) =>
  Object.fromEntries(names.map(name => [name, `/ws/${name}.ts`]));

describe('dropMappedShared', () => {
  afterEach(() => vi.restoreAllMocks());

  it('drops a shared package a mapping names, with one warning', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = drop()({
      shared: shared('@org/sdk', 'rxjs'),
      sharedMappings: mappings('@org/sdk'),
    });

    expect(Object.keys(result.shared)).toEqual(['rxjs']);
    expect(result.sharedMappings).toEqual(mappings('@org/sdk'));
    expect(warn.mock.calls).toEqual([
      [
        "'@org/sdk' is both a shared mapping and a shared package, so it is built from source as a mapping. Remove it from shared (fromPackageJson(...).skip(['@org/sdk'])) to silence this.",
      ],
    ]);
  });

  // `.package('@org/ui')` makes '@org/ui' the mapping's package.
  it("drops a shared package named like a mapping's package, every entry point", () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = drop()({
      shared: shared('@org/ui', '@org/ui/theme'),
      sharedMappings: mappings('@org/ui/button'),
    });

    expect(result.shared).toEqual({});
  });

  it('drops only the entry point a mapping names, naming an exclude', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = drop()({
      shared: shared('@org/x', '@org/x/y'),
      sharedMappings: mappings('@org/x/y'),
    });

    expect(Object.keys(flattened(result.shared))).toEqual(['@org/x']);
    expect(warn).toHaveBeenCalledWith(
      "'@org/x/y' is both a shared mapping and a shared package, so it is built from source as a mapping. Remove it from shared (secondaries: { exclude: ['y'] } on '@org/x') to silence this."
    );
  });

  // `.skip()` never removes a custom key.
  it('names .custom() for a custom key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    drop()({
      shared: clustered({
        '@org/sdk': {
          packageInfo: { entryPoint: '/ws/vendor/sdk.js', version: '1.0.0', esm: true },
        } as FlatEntry,
      }),
      sharedMappings: mappings('@org/sdk'),
    });

    expect(warn).toHaveBeenCalledWith(
      "'@org/sdk' is both a shared mapping and a shared package, so it is built from source as a mapping. Remove it from shared (its .custom() key) to silence this."
    );
  });

  it('compares no * key and no name its package excludes', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = drop()({
      shared: shared('@org/legacy', '@org/other'),
      sharedMappings: { '@org/*': '/ws/libs/*/index.ts', ...mappings('@org/legacy') },
    });

    expect(Object.keys(result.shared)).toEqual(['@org/legacy', '@org/other']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once per name across calls', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const step = drop();

    step({ shared: shared('@org/sdk'), sharedMappings: mappings('@org/sdk') });
    step({ shared: shared('@org/sdk'), sharedMappings: mappings('@org/sdk') });

    expect(warn).toHaveBeenCalledTimes(1);
  });
});
