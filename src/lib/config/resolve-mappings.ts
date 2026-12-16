import type {
  MappingPackageConfig,
  SharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import { MIGRATION_GUIDE, removedInV5 } from './migration-guide.js';
import { isPackageName, matchesAny, readBuilder } from './select-packages.js';
import { assertNoRemovedFields, kindOf } from './resolve-shared.js';
import { isPlainObject, normalizeSecondaries } from './package-secondaries.js';
import { quotedList } from '../utils/format-list.js';
import { logger } from '../utils/logger.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';

type Packages = SharedMappingsConfig['packages'];
type Declared = SharedMappingsConfig | ConfigBuilder<SharedMappingsConfig> | undefined;

export const readMappings = (
  sharedMappings: Declared,
  context: { workspaceRoot: string }
): Promise<SharedMappingsConfig | undefined> =>
  readBuilder(
    sharedMappings,
    context,
    'sharedMappings',
    "{ packages } or a builder such as fromTsConfig('tsconfig.json')"
  );

// One path for the helper's output and a hand-written object; nothing here reads a tsconfig.
export function mappingPackagesOf(sharedMappings: SharedMappingsConfig | undefined): Packages {
  if (sharedMappings !== undefined && sharedMappings !== null) assertMappingsShape(sharedMappings);
  const packages = sharedMappings?.packages ?? {};
  if (Object.keys(packages).length === 0) {
    logger.info('No mapping is shared: sharedMappings lists no packages.');
  }
  for (const [name, pkg] of Object.entries(packages)) assertMappingPackage(name, pkg, packages);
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
  platform: 'a mapping is built for the browser',
  entryPoint: 'its files are its entries',
  packageInfo: 'its files are its entries',
  packageJson: "its version comes from its library's package.json, or from version",
};

function assertMappingPackage(name: string, pkg: MappingPackageConfig, packages: Packages): void {
  const where = `Shared mapping package '${name}'`;
  if (!isPlainObject(pkg))
    throw new Error(`sharedMappings.packages '${name}' must be a plain object.`);
  const refused = Object.keys(REFUSED).find(field => Object.hasOwn(pkg, field));
  if (refused) {
    throw new Error(
      `${where} sets ${refused}, which a mapping does not take: ${REFUSED[refused]}.`
    );
  }
  assertNoRemovedFields([pkg], ['includeSecondaries']);
  assertOwnBundle(where, name, pkg, packages);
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

function assertOwnBundle(
  where: string,
  name: string,
  pkg: MappingPackageConfig & { pool?: unknown },
  packages: Packages
): void {
  const build: string = pkg.build === undefined ? 'package' : pkg.build;
  const set = [
    ...(build === 'package' ? [] : [`build: '${build}'`]),
    ...(Object.hasOwn(pkg, 'pool') ? ['pool'] : []),
  ];
  if (set.length === 0) return;
  const library = inferPackageFromSecondary(name);
  const groups =
    (build === 'pool' || set.includes('pool')) &&
    isPackageName(library) &&
    // The other packages are not checked yet, so one may have no entries.
    Object.values(packages).filter(other =>
      Object.keys(other?.entries ?? {}).some(entry => matchesAny(entry, [library]))
    ).length > 1;
  throw new Error(
    `${where} sets ${set.join(' and ')}, but each mapping package is built in a bundle of its ` +
      `own and cannot join a pool. Leave ${set.length > 1 ? 'both' : 'it'} out` +
      (groups
        ? `; to build the paths keys of '${library}' as one package, with one version, use ` +
          `fromTsConfig(...).package('${library}').`
        : '.') +
      ` See ${MIGRATION_GUIDE}#build.`
  );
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
    if (stars(key) === 1 && stars(target) === 0) {
      throw new Error(
        `${where} maps the pattern '${key}' to one file, '${target}', for every name it ` +
          `matches. Give the file a key without '*', or leave the pattern out with ` +
          `fromTsConfig(...).skip(['${key}']).`
      );
    }
    if (stars(key) > 1 || stars(target) > stars(key)) {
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
