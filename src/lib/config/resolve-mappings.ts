import type {
  MappingPackageConfig,
  SharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import { removedInV5 } from './migration-guide.js';
import { assertNoIncludeSecondaries, kindOf } from './resolve-shared.js';
import { isPlainObject, normalizeSecondaries } from './package-secondaries.js';
import { quotedList } from '../utils/format-list.js';
import { logger } from '../utils/logger.js';

type Packages = SharedMappingsConfig['packages'];
type Declared = SharedMappingsConfig | ConfigBuilder<SharedMappingsConfig> | undefined;

// What normalize reads: a builder's get() result, else `sharedMappings` as written.
export async function readMappings(
  sharedMappings: Declared,
  context: { workspaceRoot: string }
): Promise<SharedMappingsConfig | undefined> {
  const builder = sharedMappings as Partial<ConfigBuilder<SharedMappingsConfig>> | undefined;
  if (typeof builder?.get !== 'function') return sharedMappings as SharedMappingsConfig | undefined;
  const value = await builder.get(context);
  if (value === undefined || value === null) {
    throw new Error(
      `'sharedMappings' has a get() that resolved to ${value}; 'sharedMappings' takes { packages } ` +
        "or a builder such as fromTsConfig('tsconfig.json')."
    );
  }
  return value;
}

// One path for the helper's output and a hand-written object; nothing here reads a tsconfig.
export function resolveMappingsConfig(sharedMappings: SharedMappingsConfig | undefined): Packages {
  if (sharedMappings === undefined || sharedMappings === null) {
    logger.info('No mapping is shared: the config has no sharedMappings.');
    return {};
  }
  assertMappingsShape(sharedMappings);
  const packages = sharedMappings.packages ?? {};
  for (const [name, pkg] of Object.entries(packages)) assertMappingPackage(name, pkg);
  assertEntryKeysUnique(packages);
  return packages;
}

function assertMappingsShape(sharedMappings: SharedMappingsConfig): void {
  if (Array.isArray(sharedMappings)) {
    throw removedInV5(
      'A sharedMappings array',
      "sharedMappings: fromTsConfig('tsconfig.json', cfg), or leave sharedMappings out to share none",
      'shared-mappings'
    );
  }
  if (!isPlainObject(sharedMappings)) {
    throw new Error(
      "'sharedMappings' takes { packages } or a builder such as fromTsConfig('tsconfig.json'), " +
        `and is ${kindOf(sharedMappings)}.`
    );
  }
  const unknown = Object.keys(sharedMappings).filter(key => key !== 'packages');
  if (unknown.includes('entries')) {
    throw new Error(
      "'sharedMappings' has a top-level 'entries'; each package lists its own: " +
        "sharedMappings.packages['<name>'].entries."
    );
  }
  if (unknown.length > 0) {
    throw new Error(`'sharedMappings' takes only 'packages', and has ${quotedList(unknown)}.`);
  }
  const { packages } = sharedMappings;
  if (isPlainObject(packages) && typeof packages['get'] === 'function') {
    throw new Error(
      'sharedMappings.packages holds a fromTsConfig() result, which already is { packages }. ' +
        'Write sharedMappings: fromTsConfig(...).'
    );
  }
  if (packages !== undefined && !isPlainObject(packages)) {
    throw new Error(
      `sharedMappings.packages maps a package name to its config, and is ${kindOf(packages)}.`
    );
  }
}

// Field -> why a mapping does not take it.
const REFUSED: Record<string, string> = {
  platform: "a mapping is built for the config's platform",
  entryPoint: 'its files are its entries',
  packageInfo: 'its files are its entries',
  packageJson: "its version comes from its library's package.json, or from version",
  pool: 'fromTsConfig(...).package() builds mappings in one bundle',
};

function assertMappingPackage(name: string, pkg: MappingPackageConfig): void {
  const where = `Shared mapping package '${name}'`;
  if (!isPlainObject(pkg))
    throw new Error(`sharedMappings.packages '${name}' must be a plain object.`);
  const refused = Object.keys(REFUSED).find(field => Object.hasOwn(pkg, field));
  if (refused) {
    throw new Error(
      `${where} sets ${refused}, which a mapping does not take: ${REFUSED[refused]}.`
    );
  }
  assertNoIncludeSecondaries([pkg]);
  if (![undefined, 'separate', 'package'].includes(pkg.build)) {
    throw new Error(
      `${where} sets build: '${pkg.build}'; a mapping takes 'separate' or 'package'. To build ` +
        "several in one bundle, group them with fromTsConfig(...).package('<library>')."
    );
  }
  assertEntries(where, pkg.entries);
  normalizeSecondaries(name, pkg.secondaries);
  const listed = [...(pkg.secondaries?.include ?? []), ...(pkg.secondaries?.exclude ?? [])];
  if (listed.includes('.')) {
    throw new Error(
      `${where} lists '.' in secondaries, which in sharedMappings take full names, such as ` +
        `'${Object.keys(pkg.entries)[0]}'.`
    );
  }
}

const stars = (text: string) => text.split('*').length - 1;

function assertEntries(where: string, entries: unknown): void {
  const valid =
    isPlainObject(entries) &&
    Object.keys(entries).length > 0 &&
    Object.values(entries).every(value => typeof value === 'string');
  if (!valid) {
    throw new Error(
      `${where} takes entries: { '<specifier>': '<path relative to the workspace root>' }, at ` +
        'least one.'
    );
  }
  for (const [key, target] of Object.entries(entries as Record<string, string>)) {
    if (stars(key) > 1 || stars(target) > (stars(key) === 1 ? 1 : 0)) {
      throw new Error(
        `${where} maps '${key}' to '${target}'. A key takes at most one '*', and its path ` +
          'takes one only where the key has one.'
      );
    }
  }
}

// Else key order would pick one of the two silently.
function assertEntryKeysUnique(packages: Packages): void {
  const ownerOf = new Map<string, string>();
  for (const [name, pkg] of Object.entries(packages)) {
    for (const key of Object.keys(pkg.entries)) {
      const owner = ownerOf.get(key);
      if (owner !== undefined) {
        throw new Error(
          `Shared mapping packages '${owner}' and '${name}' both list the entry '${key}'; list ` +
            'it in one.'
        );
      }
      ownerOf.set(key, name);
    }
  }
}
