import path from 'path';
import { fileURLToPath } from 'url';
import type { NormalizedSharedDependenciesConfig } from '../../domain/config/dependency-config.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { SharedCacheKey } from '../../domain/core/build-adapter.contract.js';
import type { IntegrityMap } from '../../domain/core/federation-info.contract.js';
import type { PackageFiles } from '../../domain/core/federation-cache.contract.js';
import type {
  FileReaderPort,
  FileWriterPort,
  HashPort,
} from '../../domain/utils/io-port.contract.js';
import { DEFAULT_CHUNK_FILES, type ChunkFilesConfig } from '../../domain/core/chunk.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { pinOf } from '../../config/required-version.js';
import { logger } from '../../utils/logger.js';

export const getDefaultCachePath = (workspaceRoot: string) =>
  path.join(workspaceRoot, 'node_modules/.cache/native-federation');

// A bundle name never contains '.', so a dev key cannot equal another bundle's key.
const getCacheKey = (title: string, dev?: boolean) => (dev ? `${title}.dev` : title);

const META_SUFFIX = '.meta.json';

export const getFilename = (title: string, dev?: boolean) =>
  `${getCacheKey(title, dev)}${META_SUFFIX}`;

// Content-named chunks collide across bundles, so each bundle gets its own folder (core#154).
const getBundleDir = (cachePath: string, title: string, dev?: boolean) =>
  path.join(cachePath, getCacheKey(title, dev));

export type FeatureFlags = Partial<NormalizedFederationConfig['features']>;

// These flags never change what a shared bundle holds; see docs/architecture/shared-cache.md.
const UNKEYED_FEATURES: ReadonlySet<string> = new Set(['strictImports', 'importGraph']);

const featureState = (features: FeatureFlags): string =>
  Object.entries(features)
    .filter(([flag]) => !UNKEYED_FEATURES.has(flag))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([flag, on]) => `${flag}=${on ? '1' : '0'}`)
    .join(',');

// Every path that feeds a hash: one workspace at two roots gets one key and one set of names.
export const toWorkspaceRelative = (workspaceRoot: string, file: string): string =>
  path.relative(workspaceRoot, file).replace(/\\/g, '/');

// see docs/architecture/shared-cache.md
const externalsState = (externals: readonly string[]): string =>
  externals.length === 0 ? '' : `:externals=${JSON.stringify([...new Set(externals)].sort())}`;

// JSON-encoded so `1`, `'1'` and `true` stay distinct and a value cannot forge a delimiter.
const adapterState = (key: SharedCacheKey | undefined): string => {
  if (!key) return '';
  const options = Object.entries(key.options ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  return `:adapter=${JSON.stringify([key.adapter, options])}`;
};

// A cached bundle holds its chunks under their final names and its chunk imports as written.
// Only fields that differ from the default are keyed, by name, so default keys stay as they were
// and a new field moves no key.
const chunkFilesState = (chunkFiles: Required<ChunkFilesConfig>): string => {
  const changed = (Object.keys(chunkFiles) as Array<keyof ChunkFilesConfig>)
    .filter(key => chunkFiles[key] !== DEFAULT_CHUNK_FILES[key])
    .sort()
    .map(key => `${key}=${JSON.stringify(chunkFiles[key])}`);
  return changed.length === 0 ? '' : `:chunkFiles=${changed.join(',')}`;
};

export const getChecksumCore = (
  hash: HashPort,
  workspaceRoot: string,
  packages: NormalizedSharedDependenciesConfig,
  chunkFiles: Required<ChunkFilesConfig>,
  dev: '1' | '0',
  builderVersion = '',
  features: FeatureFlags = {},
  // Per-package content signal, set only for symlinked deps; '' => version-only hash.
  contentSignals: Record<string, string> = {},
  // Per-package installed version: the one that names the bundled bytes.
  resolvedVersions: Record<string, string> = {},
  adapterKey?: SharedCacheKey,
  externals: readonly string[] = [],
  // The bundle's `chunks`: it decides which files a cached bundle holds (core#216).
  chunks?: boolean
): string => {
  const rel = (file: string) => toWorkspaceRelative(workspaceRoot, file);
  // One JSON tuple per package, so a name or value cannot forge a delimiter. The publish-only
  // fields stay out: records are made from the config, never from the cache. A pinned
  // version stays, the one byte proxy of a custom entry; see docs/architecture/shared-cache.md.
  const depsState = Object.keys(packages)
    .sort()
    .map(name => {
      const { entryPoints, requiredVersion, custom, packageJson } = packages[name]!;
      return `:${JSON.stringify([
        name,
        Object.keys(entryPoints).sort(),
        resolvedVersions[name],
        pinOf(name, requiredVersion),
        custom ? [rel(custom.file), custom.esm] : null,
        packageJson ? rel(packageJson) : null,
        contentSignals[name],
      ])}`;
    })
    .join('');

  return hash
    .hash(
      'sha256',
      'deps' +
        depsState +
        `:dev=${dev}:builder=${builderVersion}:features=${featureState(features)}` +
        adapterState(adapterKey) +
        chunkFilesState(chunkFiles) +
        externalsState(externals) +
        (chunks === undefined ? '' : `:chunks=${chunks ? '1' : '0'}`)
    )
    .hex();
};

export type CacheMetadata = {
  checksum: string;
  entries: PackageFiles;
  integrity?: IntegrityMap;
  files: string[];
  chunks: string[];
  // Checked on a hit against the current plan (cache-validity.ts).
  builtBareImports: string[];
  keptBareImports: string[];
  // Loading a CommonJS package runs what the bundle keeps bare too, so its dependencies count.
  loadedForNames: boolean;
  installedDependencies: string[];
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
  const damaged = (reason: string) =>
    logger.info(`Cached ${bundleName} shared bundle is damaged (${reason}), rebuilding.`);

  return {
    dir,
    getMetadata: (checksum: string): CacheMetadata | undefined => {
      if (!io.exists(metadataFile)) return undefined;

      let cachedResult: CacheMetadata | null;
      try {
        cachedResult = JSON.parse(io.readText(metadataFile));
      } catch {
        damaged('unreadable metadata');
        return undefined;
      }
      if (cachedResult?.checksum !== checksum) return undefined;

      const missing = cachedResult.files.find(file => !io.exists(path.join(dir, file)));
      if (missing === undefined) return cachedResult;
      damaged(`'${missing}' is missing`);
      return undefined;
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
const CACHE_LAYOUT = 9;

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
