import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';
import type {
  ExposeConfig,
  FederationConfig,
  MappingPackageConfig,
} from '../domain/config/federation-config.contract.js';
import type { ChunkFilesConfig } from '../domain/core/chunk.js';
import { formatList } from '../utils/format-list.js';
import { logger } from '../utils/logger.js';
import { removedInV5 } from './migration-guide.js';

// Every option of a type, so the typecheck fails here when the two differ. `false` marks a key
// that is accepted but never named as an option.
type Options<T, Silent extends string = never> = Record<keyof T, true> & Record<Silent, false>;

const CONFIG = {
  name: true,
  version: true,
  exposes: true,
  shared: true,
  platform: true,
  sharedMappings: true,
  chunkFiles: true,
  externals: true,
  shareScope: true,
  features: true,
  // On a declared config that is passed in again.
  $version: false,
} satisfies Options<FederationConfig, '$version'>;

const FEATURES = {
  integrityHashes: true,
  strictImports: true,
  importGraph: true,
  // 4.x flags for what is always on now; each warns.
  denseChunking: false,
  denseExternals: false,
  synthesizeCjsExports: false,
} satisfies Options<
  NonNullable<FederationConfig['features']>,
  'denseChunking' | 'denseExternals' | 'synthesizeCjsExports'
>;

const CHUNK_FILES = { prefix: true, relative: true } satisfies Options<ChunkFilesConfig>;

const EXPOSE = { file: true, element: true } satisfies Options<ExposeConfig>;

const PACKAGE = {
  singleton: true,
  strictVersion: true,
  requiredVersion: true,
  secondaries: true,
  build: true,
  pool: true,
  chunks: true,
  shareScope: true,
  preload: true,
} satisfies Options<Omit<DependencyConfig, 'packageJson'>>;

const SHARED_PACKAGE = { ...PACKAGE, packageJson: true } satisfies Options<DependencyConfig>;

const MAPPING_PACKAGE = {
  ...PACKAGE,
  version: true,
  entries: true,
} satisfies Options<MappingPackageConfig>;

type Removed = Record<string, Parameters<typeof removedInV5>>;

const REMOVED: Removed = {
  skip: ['Top-level skip', "each builder's .skip([...])", 'skip-list'],
  chunks: [
    'Top-level chunks',
    "chunks per package, fromPackageJson('package.json', { chunks }) or " +
      "fromTsConfig('tsconfig.json', { chunks }); the exposed modules always split",
    'chunks',
  ],
};

const REMOVED_FEATURES: Removed = {
  mappingVersion: [
    'features.mappingVersion',
    "a version in the library's package.json, or .patch([name], { version }); strictVersion: " +
      'false only relaxes the check',
    'shared-mappings',
  ],
  ignoreUnusedDeps: [
    'features.ignoreUnusedDeps',
    'secondaries.include to publish what nothing imports',
    'ignore-unused-deps',
  ],
};

/** What `withNativeFederation` checks; the packages are checked once normalize read the builders. */
export function checkConfig(config: FederationConfig): void {
  const { features, chunkFiles, exposes, externals } = config;
  assertNone([
    ...removedOptions(config, REMOVED),
    ...removedOptions(features, REMOVED_FEATURES),
    ...unknownOptions({ 'withNativeFederation()': config }, { ...CONFIG, ...REMOVED }),
    ...unknownOptions({ features }, { ...FEATURES, ...REMOVED_FEATURES }),
    ...unknownOptions({ chunkFiles }, CHUNK_FILES),
    ...unknownOptions(exposes ?? {}, EXPOSE),
    ...(Array.isArray(externals ?? [])
      ? []
      : ["externals takes an array of names, such as ['react']."]),
  ]);
  warnRemovedFlags(features);
}

export const checkSharedPackages = (packages: object): void =>
  assertNone(unknownOptions(packages, SHARED_PACKAGE));

export const checkMappingPackages = (packages: object): void =>
  assertNone(unknownOptions(packages, MAPPING_PACKAGE));

// An option set to undefined counts as left out. An exposes entry may be a string, which has none.
const optionsIn = (cfg: unknown): string[] =>
  Object.entries(typeof cfg === 'object' && cfg !== null ? cfg : {})
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);

const removedOptions = (cfg: unknown, removed: Removed): string[] =>
  optionsIn(cfg)
    .filter(key => Object.hasOwn(removed, key))
    .map(key => removedInV5(...removed[key]!).message);

function warnRemovedFlags(features: unknown): void {
  const accepted: Record<string, boolean> = FEATURES;
  for (const flag of optionsIn(features).filter(key => !accepted[key])) {
    logger.warn(`features.${flag} was removed in v5 and has no effect: it is always on.`);
  }
}

// One line per option, with the names that set it: one in a base cfg is on every package.
function unknownOptions(configs: object, accepted: Record<string, unknown>): string[] {
  const set = Object.entries(configs).map(([name, cfg]) => ({ name, keys: optionsIn(cfg) }));
  const unknown = new Set(
    set.flatMap(({ keys }) => keys).filter(key => !Object.hasOwn(accepted, key))
  );
  const options = Object.keys(accepted).filter(key => accepted[key] === true);
  return [...unknown].map(key => {
    const names = set.filter(({ keys }) => keys.includes(key)).map(({ name }) => name);
    return (
      `Unknown option '${key}' in ${formatList(names, 3)}. ` +
      `The options are ${options.join(', ')}.`
    );
  });
}

function assertNone(mistakes: string[]): void {
  if (mistakes.length > 0) throw new Error(mistakes.join('\n'));
}
