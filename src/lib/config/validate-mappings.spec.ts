import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertMappingNames, isNonBarrelImport } from './validate-mappings.js';
import { logger } from '../utils/logger.js';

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

  // A '#'-prefixed name is a whole name; cutting at index 0 left nothing to judge.
  it('judges a name that starts with #', () => {
    expect(isNonBarrelImport('#app/helper.service')).toBe(true);
    expect(isNonBarrelImport('#app/utils')).toBe(false);
  });
});

describe('assertMappingNames', () => {
  afterEach(() => vi.restoreAllMocks());
  const NOT_A_BARREL = 'is not a barrel: a dot in its last segment makes it a file path';
  const SCHEME = "has a ':', which can make a URL read it as a scheme";
  const PATH = "has an empty, '.' or '..' segment, which can make a URL read it as a path";

  // An import map keeps each of these a bare key, whatever npm would say about it.
  it('accepts any name a URL leaves bare, at any depth', () => {
    expect(() =>
      assertMappingNames([
        '@shared',
        '~app/utils',
        'Ui',
        '@org/ui/button/icons/arrow',
        '_private',
        '@/utils',
        '@org/ui/button.js',
        '#app/utils',
        '@org/my lib',
        '@org/100%',
        '@org/ui?raw',
        '@org/ui',
        '@org/UI',
      ])
    ).not.toThrow();
  });

  it.each([
    ['@org/ui/button.component', NOT_A_BARREL],
    ['c:/ui', SCHEME],
    ['@org/a:b', SCHEME],
    ['@org//ui', PATH],
    ['@org/./ui', PATH],
    ['@org/../ui', PATH],
    ['@org/ui/', PATH],
    ['/ui', PATH],
  ])('fails %s, naming its rule', (name, rule) => {
    expect(() => assertMappingNames(['@org/fine', name])).toThrow(`- '${name}' ${rule}.`);
  });

  it('lists every offender and every rule it breaks in one message', () => {
    expect(() => assertMappingNames(['@org/a.service', '@org/fine', 'x:/y.z'])).toThrow(
      'These sharedMappings names cannot be published:\n' +
        `- '@org/a.service' ${NOT_A_BARREL}.\n` +
        `- 'x:/y.z' ${SCHEME}; ${NOT_A_BARREL}.\n` +
        'Rename it (its paths key or entry), or leave it out of sharedMappings.'
    );
  });

  // D22: 4.x cut the list at five.
  it('lists more than five offenders, none cut', () => {
    const names = Array.from({ length: 7 }, (_, i) => `@org/lib${i}.service`);

    expect(() => assertMappingNames(names)).toThrow(
      `${names.map(name => `- '${name}' ${NOT_A_BARREL}.`).join('\n')}\nRename`
    );
  });

  it('warns about nothing', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(() => assertMappingNames(['@org/a.service'])).toThrow();
    expect(warn).not.toHaveBeenCalled();
  });
});
