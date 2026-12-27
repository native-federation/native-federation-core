import semver from 'semver';
import type { RequiredVersionConfig } from '../domain/config/dependency-config.contract.js';
import { removedInV5 } from './migration-guide.js';
import { isPlainObject } from './package-secondaries.js';

type Range = NonNullable<RequiredVersionConfig['range']>;

export interface Versions {
  version: string;
  requiredVersion: string;
}

const RANGES: ReadonlySet<string> = new Set<Range>(['exact', '^', '~']);
const RENAMED_RANGES: Record<string, Range> = { minor: '^', patch: '~' };
const OPTION_FIELDS: ReadonlySet<string> = new Set(['version', 'range', 'floor', 'declared']);

// see docs/architecture/shared-packages.md. `provided` is only called without an override, so a
// package.json without a version can still be pinned.
export function resolveVersions(
  key: string,
  input: string | RequiredVersionConfig,
  provided: () => string
): Versions {
  if (typeof input === 'string') {
    const range = writtenRange(key, input);
    const version = provided();
    return checked(key, version, range === 'auto' ? derivedRange(version, '~', true) : range);
  }
  const { version: pin, range = '~', floor = true, declared } = requiredVersionConfig(key, input);
  const version = override(key, pin) ?? provided();
  // satisfies is also false for a value semver cannot read, such as 'workspace:*'.
  const fits = declared && semver.satisfies(version, declared);
  return checked(key, version, fits ? declared : derivedRange(version, range, floor));
}

export function pinOf(key: string, input: string | RequiredVersionConfig): string | undefined {
  return typeof input === 'string'
    ? undefined
    : override(key, requiredVersionConfig(key, input).version);
}

// semver.valid normalizes it: 'v1.2.3' gives '1.2.3', and build metadata drops.
export function exactVersion(what: string, value: unknown, fix: string): string {
  const valid = semver.valid(value as string);
  if (valid) return valid;
  throw new Error(`${what} ${JSON.stringify(value)}, which is not an exact version. ${fix}`);
}

// A floored range never admits a prerelease, so a prerelease keeps its tag.
export function derivedRange(base: string, range: Range, floor: boolean): string {
  if (range === 'exact') return base;
  if (!floor || semver.prerelease(base)) return `${range}${base}`;
  const { major, minor, patch } = semver.parse(base)!;
  if (range === '~') return `~${major}.${minor}.0`;
  return major > 0 ? `^${major}.0.0` : minor > 0 ? `^0.${minor}.0` : `^0.0.${patch}`;
}

function override(key: string, version: string | undefined): string | undefined {
  if (version === undefined || version === '' || version === 'auto') return undefined;
  return exactVersion(
    `'${key}' sets requiredVersion.version`,
    version,
    "Write one such as '1.2.3', or leave version out to take the provided one."
  );
}

// semver reads '' as '*', so an empty string needs its own refusal.
function writtenRange(key: string, input: string): string {
  const range = input.trim();
  if (range === 'auto' || (range && semver.validRange(range))) return range;
  throw new Error(
    `'${key}' sets requiredVersion ${JSON.stringify(input)}, which is not a semver range. Write one such as ` +
      "'^1.2.0', or 'auto'."
  );
}

function requiredVersionConfig(key: string, input: unknown): RequiredVersionConfig {
  if (!isPlainObject(input)) {
    throw new Error(
      `'${key}' sets requiredVersion to ${JSON.stringify(input)}; it takes 'auto', a semver range or ` +
        '{ version, range, floor }.'
    );
  }
  const unknown = Object.keys(input).find(field => !OPTION_FIELDS.has(field));
  if (unknown) {
    throw new Error(
      `'${key}' sets requiredVersion: { ${unknown} }; it takes { version, range, floor }.`
    );
  }
  const { range, floor } = input;
  if (floor !== undefined && typeof floor !== 'boolean') {
    throw new Error(
      `'${key}' sets requiredVersion: { floor: ${JSON.stringify(floor)} }; floor takes true or false.`
    );
  }
  if (range === undefined || RANGES.has(range as string)) return input as RequiredVersionConfig;
  const renamed = RENAMED_RANGES[range as string];
  if (renamed) {
    throw removedInV5(`requiredVersion: { range: '${range}' }`, `range: '${renamed}'`, 'version');
  }
  throw new Error(
    `'${key}' sets requiredVersion: { range: ${JSON.stringify(range)} }; range takes 'exact', '^' or '~'.`
  );
}

function checked(key: string, version: string, requiredVersion: string): Versions {
  if (semver.satisfies(version, requiredVersion)) return { version, requiredVersion };
  throw new Error(
    `'${key}' requires '${requiredVersion}', which its version ${version} does not satisfy. ` +
      'Provide a version in that range, change the range, or derive one from the provided ' +
      "version with requiredVersion: { range: '~' }."
  );
}
