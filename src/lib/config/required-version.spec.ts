import { describe, expect, it, vi } from 'vitest';
import semver from 'semver';
import { derivedRange, exactVersion, pinOf, resolveVersions } from './required-version.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import type { RequiredVersionConfig } from '../domain/config/dependency-config.contract.js';

const resolve = (input: string | RequiredVersionConfig, installed = '17.3.5') =>
  resolveVersions('rxjs', input, () => installed);

describe('resolveVersions', () => {
  // One row per input form.
  it.each<[string, string | RequiredVersionConfig, string, string]>([
    ["V1 'auto'", 'auto', '17.3.5', '~17.3.0'],
    ['V2 a written range', '^17.3.0', '17.3.5', '^17.3.0'],
    ['V2 a declared range the version fits', { declared: '^17.3.0' }, '17.3.5', '^17.3.0'],
    ['V4 a declared range it does not fit', { declared: '^18.0.0' }, '17.3.5', '~17.3.0'],
    ['V10 a declared range over a prerelease', { declared: '*' }, '1.0.0-rc.1', '~1.0.0-rc.1'],
    ['V11 a declared protocol value', { declared: 'workspace:*' }, '17.3.5', '~17.3.0'],
    ["V11 a declared ''", { declared: '' }, '17.3.5', '~17.3.0'],
    // No D15: an exact string is an exact range, not a pin.
    ['V3 an exact string', '17.3.5', '17.3.5', '17.3.5'],
    ['V5 {}', {}, '17.3.5', '~17.3.0'],
    ["V6 { range: '^' } (D60)", { range: '^' }, '17.3.5', '^17.0.0'],
    ["V7 { range: 'exact' }", { range: 'exact' }, '17.3.5', '17.3.5'],
    ['V9 a major alone', '17', '17.3.5', '17'],
    ['V9 an = range', '=17.3.5', '17.3.5', '=17.3.5'],
    ['V9 an x-range', '17.x', '17.3.5', '17.x'],
    ["V13 { range: '^', floor: false }", { range: '^', floor: false }, '17.3.5', '^17.3.5'],
    ["V17 { version: 'auto' }", { version: 'auto', range: '^' }, '17.3.5', '^17.0.0'],
    ["V17 { version: '' }", { version: '', range: '^' }, '17.3.5', '^17.0.0'],
    ['a prerelease under auto', 'auto', '18.0.0-rc.1', '~18.0.0-rc.1'],
  ])('%s', (_, input, installed, requiredVersion) => {
    expect(resolve(input, installed)).toEqual({ version: installed, requiredVersion });
    expect(semver.satisfies(installed, requiredVersion)).toBe(true);
  });

  // V14-V16: the override is the record's version, and the range derives from it.
  it.each<[RequiredVersionConfig, string]>([
    [{ version: '17.0.0', range: '^' }, '^17.0.0'],
    [{ version: '17.0.0' }, '~17.0.0'],
    [{ version: '17.0.0', range: 'exact' }, '17.0.0'],
    [{ version: '17.0.5', floor: false }, '~17.0.5'],
  ])('pins %j, deriving %s', (input, requiredVersion) => {
    expect(resolve(input)).toEqual({ version: input.version, requiredVersion });
    expect(semver.satisfies(input.version!, requiredVersion)).toBe(true);
  });

  // V18: a package.json without a version can still be built through the override.
  it('does not read the installed version under an override', () => {
    const installed = vi.fn(() => {
      throw new Error('read');
    });

    expect(resolveVersions('lib', { version: '1.0.0' }, installed)).toEqual({
      version: '1.0.0',
      requiredVersion: '~1.0.0',
    });
    expect(installed).not.toHaveBeenCalled();
  });

  it('normalizes the override as semver does', () => {
    expect(resolve({ version: 'v17.0.0' })).toEqual({
      version: '17.0.0',
      requiredVersion: '~17.0.0',
    });
  });

  // V4, V8, V10 (D16, S05-2, S05-3): one check for every range, plain semver.satisfies.
  it.each<[string, string, string]>([
    ['V4 a range below the install', '~7.5.0', '7.8.1'],
    ['V8 a range above the install', '^18.0.0', '17.3.5'],
    ['V10 a release range over a prerelease', '^18.0.0', '18.0.0-rc.1'],
  ])('%s throws, naming the key, the version and the range', (_, input, installed) => {
    expect(() => resolve(input, installed)).toThrow(
      `'rxjs' requires '${input}', which its version ${installed} does not satisfy. Provide a ` +
        'version in that range, change the range, or derive one from the provided version with ' +
        "requiredVersion: { range: '~' }."
    );
  });

  // A pin outside the install is the point of an override, so it is never checked against it.
  it('lets an override sit outside the installed version', () => {
    expect(resolve({ version: '16.0.0', range: '^' })).toEqual({
      version: '16.0.0',
      requiredVersion: '^16.0.0',
    });
  });

  // V11 (D62, S05-7): semver reads '' as '*', so it needs its own refusal.
  it.each(['workspace:*', 'latest', 'catalog:', '', '  '])(
    'throws for the string %j, naming the key',
    input => {
      expect(() => resolve(input)).toThrow(
        `'rxjs' sets requiredVersion ${JSON.stringify(input)}, which is not a semver range. Write one such as ` +
          "'^1.2.0', or 'auto'."
      );
    }
  );

  it('validates a string before reading the installed version', () => {
    const installed = vi.fn(() => '1.0.0');

    expect(() => resolveVersions('ws', 'workspace:*', installed)).toThrow('not a semver range');
    expect(installed).not.toHaveBeenCalled();
  });

  // V12: each names the v5 form or the key.
  it.each([
    ['minor', '^'],
    ['patch', '~'],
  ])("throws for range: '%s', naming '%s'", (range, renamed) => {
    expect(() => resolve({ range } as never)).toThrow(
      `requiredVersion: { range: '${range}' } was removed in v5. Use range: '${renamed}'. See ` +
        `${MIGRATION_GUIDE}#version.`
    );
  });

  it('throws for an unknown range', () => {
    expect(() => resolve({ range: '>' } as never)).toThrow(
      `'rxjs' sets requiredVersion: { range: ">" }; range takes 'exact', '^' or '~'.`
    );
  });

  it.each(['^17', 'latest', '17'])('throws for the override %j, which is not exact', version => {
    expect(() => resolve({ version })).toThrow(
      `'rxjs' sets requiredVersion.version "${version}", which is not an exact version. Write ` +
        "one such as '1.2.3', or leave version out to take the provided one."
    );
  });

  // A JS config can pass anything: 'no' would otherwise floor and 0 would not.
  it.each(['no', 0, null])('throws for floor: %j, naming true or false', floor => {
    expect(() => resolve({ range: '^', floor } as never)).toThrow(
      `'rxjs' sets requiredVersion: { floor: ${JSON.stringify(floor)} }; floor takes true or false.`
    );
  });

  // A declared range is written in trimmed, so a written one is published trimmed too.
  it('publishes a written range trimmed', () => {
    expect(resolve(' ^17.0.0 ')).toEqual({ version: '17.3.5', requiredVersion: '^17.0.0' });
  });

  it('throws for a field the object does not take', () => {
    expect(() => resolve({ ranges: '^' } as never)).toThrow(
      "'rxjs' sets requiredVersion: { ranges }; it takes { version, range, floor }."
    );
  });

  // federation.config.js is plain JS.
  it.each([null, 17, ['^17.0.0']])('throws for %j', input => {
    expect(() => resolve(input as never)).toThrow(
      "it takes 'auto', a semver range or { version, range, floor }."
    );
  });
});

describe('pinOf', () => {
  it.each<[string | RequiredVersionConfig, string | undefined]>([
    ['auto', undefined],
    ['17.0.0', undefined],
    [{}, undefined],
    [{ version: 'auto' }, undefined],
    [{ version: '' }, undefined],
    [{ version: '17.0.0' }, '17.0.0'],
  ])('reads %j as %s', (input, pin) => {
    expect(pinOf('rxjs', input)).toBe(pin);
  });
});

// floor is on unless a row says otherwise; each result admits its base.
describe('derivedRange', () => {
  it.each<[string, '^' | '~' | 'exact', boolean, string]>([
    ['17.3.5', '~', true, '~17.3.0'],
    ['17.3.5', '^', true, '^17.0.0'],
    ['17.3.5', 'exact', true, '17.3.5'],
    ['17.3.5', '~', false, '~17.3.5'],
    ['17.3.5', '^', false, '^17.3.5'],
    ['17.3.5', 'exact', false, '17.3.5'],
    ['0.14.2', '^', true, '^0.14.0'],
    ['0.0.7', '^', true, '^0.0.7'],
    ['0.0.7', '~', true, '~0.0.0'],
    ['18.0.0-rc.1', '~', true, '~18.0.0-rc.1'],
    ['18.0.0-rc.1', '^', true, '^18.0.0-rc.1'],
    ['1.0.0+sha', '~', true, '~1.0.0'],
  ])('derives %s with %s (floor: %s) as %s', (base, range, floor, result) => {
    expect(derivedRange(base, range, floor)).toBe(result);
    expect(semver.satisfies(base, result)).toBe(true);
  });
});

describe('exactVersion', () => {
  it.each([
    ['1.2.3', '1.2.3'],
    ['v1.2.3', '1.2.3'],
    ['1.2.3+sha', '1.2.3'],
  ])('normalizes %s to %s', (value, version) => {
    expect(exactVersion('x', value, '')).toBe(version);
  });

  it.each(['1.0', '=1.2.3', '^1.2.3', 'auto', '', 17, undefined])(
    'throws for %j, naming it',
    value => {
      expect(() => exactVersion("'lib' has version", value, 'Fix it.')).toThrow(
        `'lib' has version ${JSON.stringify(value)}, which is not an exact version. Fix it.`
      );
    }
  );
});
