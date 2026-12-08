import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertMappingNames,
  assertMappingPackagePrefixes,
  assertNoConfigUnderMappingPackage,
  isNonBarrelImport,
  warnUnmatchedMappingPackages,
  warnSharedEntryPoints,
  warnUnmatchedMappingPatterns,
} from './validate-mappings.js';
import { logger } from '../utils/logger.js';
import * as path from 'path';
import { mappingPackages } from './__test-helpers__/mapping-packages.js';

describe('isNonBarrelImport', () => {
  it('accepts barrel specifiers', () => {
    expect(['@org/ui', '@org/ui/button', 'lodash-es'].filter(isNonBarrelImport)).toEqual([]);
  });

  // The cases the Angular adapter's checkForInvalidImports rejects; kept in lockstep with it.
  it('rejects a dot in the last segment', () => {
    expect(
      ['@org/ui/button.component', 'lodash.merge', '@scope/lib.v2'].filter(isNonBarrelImport)
    ).toEqual(['@org/ui/button.component', 'lodash.merge', '@scope/lib.v2']);
  });

  it('allows a real file extension', () => {
    expect(['@org/ui/button.js', '@org/data/schema.json'].filter(isNonBarrelImport)).toEqual([]);
  });

  // A dot in an earlier segment is fine — only the resolved last segment matters.
  it('ignores dots outside the last segment', () => {
    expect(isNonBarrelImport('@org/v1.2/button')).toBe(false);
  });

  it('strips a query or hash before judging', () => {
    expect(isNonBarrelImport('@org/ui/button?raw')).toBe(false);
    expect(isNonBarrelImport('@org/ui/button.component?raw')).toBe(true);
  });
});

describe('assertMappingNames', () => {
  // None of these breaks an import map key or a file name, whatever npm would say about it.
  it('accepts any name that works as a URL and a file name, at any depth', () => {
    expect(() =>
      assertMappingNames([
        '@shared',
        '~app/utils',
        'Ui',
        '@org/ui/button/icons/arrow',
        '_private',
        '@/utils',
        '@org/ui/button.js',
      ])
    ).not.toThrow();
  });

  it.each([
    [
      '@org/ui/button.component',
      'is not a barrel: a dot in its last segment makes it a file path, which an import map does not resolve',
    ],
    ['@org/my lib', "has a reserved character (' ')"],
    ['#internal/ui', "has a reserved character ('#')"],
    ['@org/ui?raw', "has a reserved character ('?')"],
    ['@org/100%', "has a reserved character ('%')"],
    ['c:/ui', "has a reserved character (':')"],
    ['@org\\ui', "has a reserved character ('\\')"],
    ['@org/*', "has a reserved character ('*')"],
    ['@org/<ui>', "has a reserved character ('<')"],
    ['@org/a|b', "has a reserved character ('|')"],
    ['@org/"ui"', "has a reserved character ('\"')"],
    ['@org//ui', "has an empty, '.' or '..' segment"],
    ['@org/./ui', "has an empty, '.' or '..' segment"],
    ['@org/../ui', "has an empty, '.' or '..' segment"],
    ['@org/ui/', "has an empty, '.' or '..' segment"],
  ])('fails %s, naming its rule', (name, rule) => {
    expect(() => assertMappingNames(['@org/fine', name])).toThrow(`- '${name}' ${rule}.`);
  });

  // On a case-insensitive disk the two bundles would be one file.
  it('fails two names that differ only in case, naming each', () => {
    expect(() => assertMappingNames(['@org/ui', '@org/UI'])).toThrow(
      "- '@org/ui' differs from '@org/UI' only in case.\n- '@org/UI' differs from '@org/ui' only in case."
    );
  });

  it('lists every offender and every rule it breaks in one message', () => {
    expect(() =>
      assertMappingNames(['@org/a.service', '@org/fine', '@org/my lib/x.y', '@org/B', '@org/b'])
    ).toThrow(
      'These sharedMappings names cannot be published, since each is an import map key and part ' +
        'of a file name:\n' +
        "- '@org/a.service' is not a barrel: a dot in its last segment makes it a file path, which an import map does not resolve.\n" +
        "- '@org/my lib/x.y' has a reserved character (' '); is not a barrel: a dot in its last segment makes it a file path, which an import map does not resolve.\n" +
        "- '@org/B' differs from '@org/b' only in case.\n" +
        "- '@org/b' differs from '@org/B' only in case."
    );
  });

  it('warns about nothing', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(() => assertMappingNames(['@org/a.service'])).toThrow();
    expect(warn).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('assertMappingPackagePrefixes', () => {
  it.each([
    ['@org/lib'],
    ['@org/lib/testing'],
    ['@events/evaluation/core'],
    ['lib'],
    ['libs/ui'],
    ['~app/utils'],
  ])('accepts %s', prefix => {
    expect(() => assertMappingPackagePrefixes([prefix])).not.toThrow();
  });

  // '@org' would be coarser than the name rule; the rest are not a name at all.
  it.each([['@org'], ['@org/'], ['@org/lib/'], ['@org/lib/*'], ['@org/*/x'], ['@org//lib'], ['']])(
    'rejects %j',
    prefix => {
      expect(() => assertMappingPackagePrefixes([prefix])).toThrow(/is not a package name/);
    }
  );
});

describe('assertNoConfigUnderMappingPackage', () => {
  it.each([['@org/lib'], ['@org/lib/testing'], ['@org/lib/*']])(
    'rejects a config for %s under the declared package',
    pattern => {
      expect(() => assertNoConfigUnderMappingPackage([pattern], ['@org/lib'])).toThrow(
        `Shared mapping config '${pattern}' sits under declared package '@org/lib'`
      );
    }
  );

  // A broader pattern still configures every mapping outside the package.
  it.each([['@org/library'], ['@org/*'], ['@org/lib*'], ['*'], ['@other/lib']])(
    'lets %s through',
    pattern => {
      expect(() => assertNoConfigUnderMappingPackage([pattern], ['@org/lib'])).not.toThrow();
    }
  );
});

describe('warnUnmatchedMappingPackages', () => {
  afterEach(() => vi.restoreAllMocks());

  const keys = ['@s/c/t', '@s/c/t/sort', '@d/*', '@e/x/*', '@f/li*'];

  // Declarations live in a module every remote imports, so one only matters if no key reaches it.
  it.each([['@s/c/t'], ['@s/c'], ['@d/lib'], ['@d/lib/sub'], ['@e/x'], ['@f/lib']])(
    'stays quiet for %s, which a key reaches',
    prefix => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      warnUnmatchedMappingPackages([prefix], keys);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it.each([['@s/c/table'], ['@s/c/t/sort/x'], ['@other/lib'], ['@f/other']])(
    'warns for %s',
    prefix => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      warnUnmatchedMappingPackages([prefix], keys);
      expect(warn).toHaveBeenCalledWith(
        `Shared mapping package '${prefix}' covers no tsconfig paths key.`
      );
    }
  );

  // A catch-all key (ambient types, say) would reach any prefix, so it cannot hide a typo.
  it.each([['*'], ['*/index']])('still warns next to the catch-all key %s', key => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnUnmatchedMappingPackages(['@typo/lib'], [key]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('warnUnmatchedMappingPatterns', () => {
  afterEach(() => vi.restoreAllMocks());

  const TSCONFIG = '/ws/tsconfig.json';
  const keys = ['@org/ui', '@org/utils/*', '@shared/*'];

  // The same matching the selection uses, so a pattern that shares something never warns.
  it.each([['@org/ui'], ['@org/utils/*'], ['@shared/*'], ['@org/*']])(
    'stays quiet for %s, which selects a key',
    pattern => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      warnUnmatchedMappingPatterns([pattern], keys, TSCONFIG);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  // Selection matches keys against patterns, not the reverse: a concrete pattern never selects a
  // wildcard key, so '@shared/table' shares nothing next to '@shared/*'.
  it('warns for a concrete pattern under a wildcard key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnUnmatchedMappingPatterns(['@shared/table'], keys, TSCONFIG);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when nothing is declared (share all)', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnUnmatchedMappingPatterns([], [], TSCONFIG);
    expect(warn).not.toHaveBeenCalled();
  });

  it('names the patterns that select nothing, once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnUnmatchedMappingPatterns(['@org/ui', '@org/uii', '@other/*'], keys, TSCONFIG);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Shared mappings '@org/uii', '@other/*' match no paths key in /ws/tsconfig.json, so they are not shared."
    );
  });

  // core#163: a build that read a tsconfig without `paths` dropped every mapping silently.
  it('says when the tsconfig defines no paths at all', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnUnmatchedMappingPatterns(['@react-internal/ui'], [], TSCONFIG);
    expect(warn).toHaveBeenCalledWith(
      "Shared mapping '@react-internal/ui' matches no paths key in /ws/tsconfig.json, which defines no paths, so it is not shared."
    );
  });
});

describe('warnSharedEntryPoints', () => {
  const cfg = { singleton: true, strictVersion: true };
  const file = path.join('/ws', 'libs/ui/src/index.ts');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns once per file shared under specifiers in different packages', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnSharedEntryPoints(mappingPackages({ '@org/ui': file, '@legacy/ui': file }), '/ws');
    expect(warn.mock.calls).toEqual([
      [
        "Shared mappings '@org/ui' and '@legacy/ui' both point at libs/ui/src/index.ts. A remote " +
          'that imports both evaluates that file twice. Share one of them and leave the other out ' +
          'with fromTsConfig(...).skip([...]).',
      ],
    ]);
  });

  it('names every specifier on the file', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnSharedEntryPoints(mappingPackages({ '@a/ui': file, '@b/ui': file, '@c/ui': file }), '/ws');
    expect(warn.mock.calls).toEqual([
      [
        "Shared mappings '@a/ui', '@b/ui' and '@c/ui' all point at libs/ui/src/index.ts. A remote " +
          'that imports several evaluates that file more than once. Share one of them and leave the ' +
          'others out with fromTsConfig(...).skip([...]).',
      ],
    ]);
  });

  // Two in one package and one outside still make two packages on the file.
  it('names all three when two of them share a package', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnSharedEntryPoints(
      mappingPackages(
        { '@org/ui': file, '@a/ui': file, '@org/ui/legacy': file },
        { sharedMappingPackages: { '@org/ui': cfg } }
      ),
      '/ws'
    );
    expect(warn.mock.calls).toEqual([
      [
        "Shared mappings '@org/ui', '@org/ui/legacy' and '@a/ui' all point at " +
          'libs/ui/src/index.ts. A remote that imports several evaluates that file more than once. ' +
          'Share one of them and leave the others out with fromTsConfig(...).skip([...]).',
      ],
    ]);
  });

  it('stays quiet for specifiers of one package', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnSharedEntryPoints(
      mappingPackages(
        { '@org/ui': file, '@org/ui/legacy': file },
        { sharedMappingPackages: { '@org/ui': cfg } }
      ),
      '/ws'
    );
    expect(warn).not.toHaveBeenCalled();
  });

  // Normalize holds a folder target as a folder, so it is another file than its index.
  it('compares entry points as normalize holds them', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    warnSharedEntryPoints(
      mappingPackages({ '@org/ui': file, '@legacy/ui': path.dirname(file) }),
      '/ws'
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
