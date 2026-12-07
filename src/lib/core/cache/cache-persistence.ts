import path from 'path';
import { fileURLToPath } from 'url';
import type { NormalizedDependencyConfig } from '../../domain/config/dependency-config.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { SharedCacheKey } from '../../domain/core/build-adapter.contract.js';
import type { IntegrityMap, SharedInfo } from '../../domain/core/federation-info.contract.js';
import type {
  FileReaderPort,
  FileWriterPort,
  HashPort,
} from '../../domain/utils/io-port.contract.js';
import { DEFAULT_CHUNK_NAMES, type ChunkNames } from '../../domain/core/chunk.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';

export const getDefaultCachePath = (workspaceRoot: string) =>
  path.join(workspaceRoot, 'node_modules/.cache/native-federation');

const getCacheKey = (title: string, dev?: boolean) => `${title}${dev ? '-dev' : ''}`;

const META_SUFFIX = '.meta.json';

export const getFilename = (title: string, dev?: boolean) =>
  `${getCacheKey(title, dev)}${META_SUFFIX}`;

// Content-named chunks collide across bundles, so each bundle gets its own folder (core#154).
const getBundleDir = (cachePath: string, title: string, dev?: boolean) =>
  path.join(cachePath, getCacheKey(title, dev));

export type FeatureFlags = Partial<NormalizedFederationConfig['features']>;

// Check-only flags never change what a shared bundle holds; see docs/architecture/shared-cache.md.
const UNKEYED_FEATURES: ReadonlySet<string> = new Set(['strictImports']);

const featureState = (features: FeatureFlags): string =>
  Object.entries(features)
    .filter(([flag]) => !UNKEYED_FEATURES.has(flag))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([flag, on]) => `${flag}=${on ? '1' : '0'}`)
    .join(',');

// Fields `buildResult` copies from the config straight into SharedInfo, so they ship in
// remoteEntry.json. A cache hit replays the recorded shared records verbatim, so a change to any
// of them must miss — otherwise the runtime negotiates versions against stale metadata. `version`
// is covered by the version segment of the key.
const SHARED_INFO_FIELDS = [
  'requiredVersion',
  'singleton',
  'strictVersion',
  'shareScope',
  'pool',
  'preload',
] as const;

// Every path that feeds a hash: one workspace at two roots gets one key and one set of names.
export const toWorkspaceRelative = (workspaceRoot: string, file: string): string =>
  path.relative(workspaceRoot, file).replace(/\\/g, '/');

// A configured packageInfo replaces resolution, so where it points decides the bytes.
const packageInfoState = (
  { packageInfo }: NormalizedDependencyConfig,
  workspaceRoot: string
): string =>
  packageInfo
    ? `^${JSON.stringify([toWorkspaceRelative(workspaceRoot, packageInfo.entryPoint), packageInfo.esm])}`
    : '';

// A repointed package misses.
const packageJsonState = (
  { packageJson }: NormalizedDependencyConfig,
  workspaceRoot: string
): string =>
  packageJson ? `>${JSON.stringify(toWorkspaceRelative(workspaceRoot, packageJson))}` : '';

// JSON-encoded so a value containing a delimiter cannot forge one; fixed field order, so no sort.
const sharedInfoState = (config: NormalizedDependencyConfig): string => {
  const values = SHARED_INFO_FIELDS.map(field => config[field] ?? null);
  return values.every(value => value === null) ? '' : `!${JSON.stringify(values)}`;
};

// see docs/architecture/shared-cache.md
const externalsState = (externals: readonly string[]): string =>
  externals.length === 0 ? '' : `:externals=${JSON.stringify([...new Set(externals)].sort())}`;

// JSON-encoded so `1`, `'1'` and `true` stay distinct and a value cannot forge a delimiter.
const adapterState = (key: SharedCacheKey | undefined): string => {
  if (!key) return '';
  const options = Object.entries(key.options ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  return `:adapter=${JSON.stringify([key.adapter, options])}`;
};

// A cached bundle holds its chunk imports already rewritten. Only names that differ from the
// default are keyed, by name, so default keys stay as they were and a new name moves no key.
const chunkNamesState = (names: ChunkNames): string => {
  const changed = (Object.keys(names) as Array<keyof ChunkNames>)
    .filter(key => names[key] !== DEFAULT_CHUNK_NAMES[key])
    .sort()
    .map(key => `${key}=${JSON.stringify(names[key])}`);
  return changed.length === 0 ? '' : `:chunkNames=${changed.join(',')}`;
};

export const getChecksumCore = (
  hash: HashPort,
  workspaceRoot: string,
  shared: Record<string, NormalizedDependencyConfig>,
  chunkNames: ChunkNames,
  dev: '1' | '0',
  builderVersion = '',
  features: FeatureFlags = {},
  // Per-key content signal, set only for symlinked deps; empty map => version-only hash.
  contentSignals: Record<string, string> = {},
  // Per-key installed version — the only version that can change the bundled bytes, so it wins
  // outright. An omitted map falls back to the declared range for every key, reproducing the
  // pre-installed-version checksum byte for byte.
  resolvedVersions: Record<string, string> = {},
  adapterKey?: SharedCacheKey,
  externals: readonly string[] = [],
  // The bundle's `chunks`: it decides which files a cached bundle holds (core#216).
  chunks?: boolean
): string => {
  const depsState = Object.keys(shared)
    .sort()
    .reduce((clean, name) => {
      const installed = resolvedVersions[name];
      const declared = shared[name]!.version;

      const version = installed ? `~${installed}` : declared ? `@${declared}` : '';
      const signal = contentSignals[name] ? `#${contentSignals[name]}` : '';
      return (
        clean +
        ':' +
        name +
        version +
        sharedInfoState(shared[name]!) +
        packageInfoState(shared[name]!, workspaceRoot) +
        packageJsonState(shared[name]!, workspaceRoot) +
        signal
      );
    }, 'deps');

  return hash
    .hash(
      'sha256',
      depsState +
        `:dev=${dev}:builder=${builderVersion}:features=${featureState(features)}` +
        adapterState(adapterKey) +
        chunkNamesState(chunkNames) +
        externalsState(externals) +
        (chunks === undefined ? '' : `:chunks=${chunks ? '1' : '0'}`)
    )
    .hex();
};

export type CacheMetadata = {
  checksum: string;
  shared: SharedInfo[];
  integrity?: IntegrityMap;
  files: string[];
  // Checked on a hit against the current plan (cache-validity.ts).
  builtBareImports: string[];
  keptBareImports: string[];
  adapterData?: unknown;
};

type CachePort = FileReaderPort & FileWriterPort;

export const cacheEntryCore = (
  io: CachePort,
  pathToCache: string,
  bundleName: string,
  dev?: boolean
) => {
  const metadataFile = path.join(pathToCache, getFilename(bundleName, dev));
  const dir = getBundleDir(pathToCache, bundleName, dev);
  const readMetadata = (): CacheMetadata => JSON.parse(io.readText(metadataFile));

  return {
    dir,
    getMetadata: (checksum: string): CacheMetadata | undefined => {
      if (!io.exists(metadataFile)) return undefined;

      const cachedResult = readMetadata();
      if (cachedResult.checksum !== checksum) return undefined;
      return cachedResult;
    },
    persist: (payload: CacheMetadata) => {
      io.writeText(metadataFile, JSON.stringify(payload));
    },
    copyFiles: (fullOutputPath: string, { files }: CacheMetadata) => {
      io.mkdirp(fullOutputPath);

      files.forEach(file => {
        const cachedFile = path.join(dir, file);
        if (!io.exists(cachedFile))
          throw new Error(
            `Cached artifact '${file}' recorded in '${metadataFile}' is missing. ` +
              `Delete '${pathToCache}' and rebuild.`
          );
        io.copyFile(cachedFile, path.join(fullOutputPath, file));
      });
    },
    clear: () => {
      logger.debug(`Purging cached bundle '${dir}'.`);
      // Metadata first: an interrupted clear must not leave metadata listing files that are gone.
      if (io.exists(metadataFile)) io.remove(metadataFile);
      io.removeDir(dir);
      io.mkdirp(dir);
    },
  };
};

const STAMP_FILE = '.nf-cache.json';
// Bump when the on-disk layout changes within a minor.
const CACHE_LAYOUT = 4;

type CacheStamp = { layout: number; version: string };

const minorOf = (version: string) => /^\d+\.\d+/.exec(version)?.[0] ?? version;

const readStamp = (io: CachePort, file: string): CacheStamp | undefined => {
  if (!io.exists(file)) return undefined;
  try {
    return JSON.parse(io.readText(file));
  } catch {
    return undefined;
  }
};

// Patch releases already miss per bundle through the checksum;
// see docs/architecture/shared-cache.md
export const prepareCacheCore = (io: CachePort, cachePath: string, builderVersion: string) => {
  const stampFile = path.join(cachePath, STAMP_FILE);
  const stamp = readStamp(io, stampFile);
  if (stamp?.layout === CACHE_LAYOUT && minorOf(stamp.version) === minorOf(builderVersion)) return;

  if (io.exists(stampFile)) {
    logger.debug(`Purging cache folder '${cachePath}' written by another builder version.`);
    io.removeDir(cachePath);
  } else {
    // Without a stamp the folder may not be ours (a misdirected cachePath), so only cache entries
    // go; an entry without its metadata can never hit, and older layouts' loose files stay behind.
    for (const name of io.readDir(cachePath).filter(n => n.endsWith(META_SUFFIX))) {
      io.remove(path.join(cachePath, name));
      io.removeDir(path.join(cachePath, name.slice(0, -META_SUFFIX.length)));
    }
  }
  io.mkdirp(cachePath);
  io.writeText(stampFile, JSON.stringify({ layout: CACHE_LAYOUT, version: builderVersion }));
};

export const prepareCache = (cachePath: string) =>
  prepareCacheCore(
    nodeIo,
    cachePath,
    parseBuilderVersion(readBuilderPackageJson(nodeIo, fileURLToPath(import.meta.url)))
  );

// Walk up to the nearest package.json: the file's depth differs across src/dist/test layouts.
export function readBuilderPackageJson(io: FileReaderPort, fromFile: string): string {
  let dir = path.dirname(fromFile);
  for (;;) {
    const candidate = path.join(dir, 'package.json');
    if (io.exists(candidate)) return io.readText(candidate);
    const parent = path.dirname(dir);
    // Stop at the package boundary: terminate at the filesystem root, and never ascend past a
    // node_modules dir into an unrelated (consumer / monorepo-root) package.json.
    if (parent === dir || path.basename(parent) === 'node_modules') return '{}';
    dir = parent;
  }
}

export function parseBuilderVersion(packageJson: string): string {
  try {
    return JSON.parse(packageJson).version ?? '';
  } catch {
    return '';
  }
}
