import * as path from 'path';
import { DEFAULT_SKIP_LIST, isInSkipList, prepareSkipList } from './default-skip-list.js';
import { type SkipList } from '../domain/config/skip-list.contract.js';
import { findDepPackageJson, sharedPackageJsonRepository } from '../utils/package/package-info.js';
import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import { logger } from '../utils/logger.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';
import type {
  AutoRequiredOptions,
  DependencyConfig,
  IncludeSecondariesOptions,
  ResolvedSharedExternalsConfig,
  ShareAllExternalsOptions,
  ShareExternalsOptions,
} from '../domain/config/dependency-config.contract.js';
import { readDependencySources, type DependencySource } from './dependency-sources.js';
import { findPackageJson, inferProjectPathCore } from './project-paths.js';
import { isInferVersion, lookupVersion, publishedRequiredVersion } from './version-lookup.js';
import { addSecondaries, getSecondaries } from './secondaries.js';
import { matchesWildcard } from '../utils/path-patterns.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';

// Where a package is looked up: the folder of the package.json that declares it, else `fallback`.
export interface DependencyLookup {
  sources: ReadonlyMap<string, DependencySource>;
  fallback: string;
}

const folderOf = ({ sources, fallback }: DependencyLookup, key: string): string => {
  const source = sources.get(getPkgFolder(key));
  return source ? path.dirname(source.packageJson) : fallback;
};

// The lookup for one projectPath, read against the workspace root of the config context.
export function projectLookup(
  io: FileReaderPort,
  projectPath: string | undefined,
  repo: PackageJsonRepository
): DependencyLookup {
  const project = inferProjectPathCore(io, projectPath);
  return {
    sources: readDependencySources(repo, [project]),
    fallback: path.dirname(findPackageJson(io, project)),
  };
}

export const fromPackageJson = (
  baseCfg: ShareAllExternalsOptions = {
    singleton: true,
    strictVersion: true,
    requiredVersion: 'auto',
    build: 'package',
  },
  projectPath?: string
): PackageJsonDependenciesBuilder => {
  const skipList: SkipList = [...DEFAULT_SKIP_LIST];
  const selection: string[] = [];
  let overrides: ShareExternalsOptions = {};
  const patches: SharedPatch[] = [];

  const select = (patterns: string[]) => {
    selection.push(...patterns);
    return builder;
  };

  const builder: PackageJsonDependenciesBuilder = {
    only: select,
    filter: select,
    skip(externals: SkipList) {
      skipList.push(...externals);
      return builder;
    },
    override(externals: ShareExternalsOptions) {
      overrides = { ...overrides, ...externals };
      return builder;
    },
    patch(patterns: string[], cfg: Partial<DependencyConfig>) {
      patches.push({ patterns, cfg });
      return builder;
    },
    get() {
      return shareAllCore(
        nodeIo,
        baseCfg,
        {
          skipList,
          overrides,
          patches,
          ...(selection.length > 0 && { filter: [...selection] }),
        },
        projectLookup(nodeIo, projectPath, sharedPackageJsonRepository),
        sharedPackageJsonRepository
      );
    },
  };

  return builder;
};

export function shareAll(
  config: ShareAllExternalsOptions,
  opts: {
    skipList?: SkipList;
    projectPath?: string;
    overrides?: ShareExternalsOptions;
  } = {}
): ResolvedSharedExternalsConfig {
  const { projectPath, ...rest } = opts;
  return shareAllCore(
    nodeIo,
    config,
    rest,
    projectLookup(nodeIo, projectPath, sharedPackageJsonRepository),
    sharedPackageJsonRepository
  );
}

export function share(
  configuredShareObjects: ShareExternalsOptions,
  projectPath = '',
  skipList = DEFAULT_SKIP_LIST
): ResolvedSharedExternalsConfig {
  return shareCore(
    nodeIo,
    configuredShareObjects,
    projectLookup(nodeIo, projectPath, sharedPackageJsonRepository),
    skipList,
    sharedPackageJsonRepository
  );
}

export function shareAllCore(
  io: FileReaderPort & GlobPort,
  config: ShareAllExternalsOptions,
  opts: {
    skipList?: SkipList;
    overrides?: ShareExternalsOptions;
    patches?: SharedPatch[];
    filter?: string[];
  },
  lookup: DependencyLookup,
  repo: PackageJsonRepository
): ResolvedSharedExternalsConfig {
  const sharedExternals: ShareExternalsOptions = {};
  const skipList = opts.skipList ?? DEFAULT_SKIP_LIST;

  for (const [key, { range }] of lookup.sources) {
    if (isInSkipList(key, prepareSkipList(skipList))) {
      continue;
    }
    if (opts.filter && !opts.filter.some(f => matchesWildcard(key, f))) {
      continue;
    }
    if (opts.overrides && Object.hasOwn(opts.overrides, key)) {
      continue;
    }

    const requiredVersionCfg = (config.requiredVersion ?? undefined) as
      string | AutoRequiredOptions | undefined;
    const isAutoObject = typeof requiredVersionCfg === 'object';
    const inferVersion = !requiredVersionCfg || requiredVersionCfg === 'auto' || isAutoObject;

    let requiredVersion: string;
    if (inferVersion) {
      requiredVersion = publishedRequiredVersion(
        range,
        key,
        folderOf(lookup, key),
        repo,
        isAutoObject
          ? {
              range: requiredVersionCfg.range,
              version: requiredVersionCfg.version ?? config.version,
            }
          : undefined
      );
    } else {
      requiredVersion = requiredVersionCfg as string;
    }

    sharedExternals[key] = { ...config, requiredVersion };
  }

  const finalExternalList = applyPatches(sharedExternals, opts.patches, opts.overrides);

  return {
    ...shareCore(io, finalExternalList, lookup, skipList, repo),
    ...(!opts.overrides ? {} : shareCore(io, opts.overrides, lookup, skipList, repo)),
  };
}

export interface SharedPatch {
  patterns: string[];
  cfg: Partial<DependencyConfig>;
}

/**
 * Merges patches onto the shared packages in call order. Patterns are matched against the
 * package.json dependency names, before secondaries are expanded, so a patch reaches a secondary
 * only through its package. A pattern that matches nothing is ignored with a warning.
 */
function applyPatches(
  sharedExternals: ShareExternalsOptions,
  patches: SharedPatch[] | undefined,
  overrides: ShareExternalsOptions | undefined
): ShareExternalsOptions {
  if (!patches) {
    return sharedExternals;
  }

  const result = { ...sharedExternals };

  for (const { patterns, cfg } of patches) {
    for (const pattern of patterns) {
      const matches = Object.keys(result).filter(key => matchesWildcard(key, pattern));

      if (matches.length === 0) {
        const shadowedByOverride =
          !!overrides &&
          Object.keys(overrides).some(o => o === pattern || matchesWildcard(o, pattern));
        logger.warn(
          shadowedByOverride
            ? `Ignoring patch for '${pattern}': it is already configured via 'overrides' ('patch' and 'overrides' are mutually exclusive per external).`
            : `Ignoring patch for '${pattern}': it matches no shared package (unknown dependency, skipped, not selected by only(), or a secondary entry point).`
        );
        continue;
      }

      for (const key of matches) {
        result[key] = { ...result[key], ...cfg };
      }
    }
  }

  return result;
}

export function shareCore(
  io: FileReaderPort & GlobPort,
  configuredShareObjects: ShareExternalsOptions,
  lookup: DependencyLookup,
  skipList: SkipList,
  repo: PackageJsonRepository
): ResolvedSharedExternalsConfig {
  const preparedSkipList = prepareSkipList(skipList);

  const shareObjects = { ...configuredShareObjects };

  const result: Record<string, DependencyConfig> = {};

  for (const key in shareObjects) {
    let includeSecondaries: IncludeSecondariesOptions = false;
    const { requiredVersion: requiredVersionCfg, ...rest } = shareObjects[key]!;
    const shareObject: DependencyConfig = {
      ...rest,
      ...(typeof requiredVersionCfg === 'string' && {
        requiredVersion: requiredVersionCfg,
      }),
    };

    if (
      requiredVersionCfg === 'auto' ||
      (isInferVersion() && typeof requiredVersionCfg === 'undefined') ||
      typeof requiredVersionCfg === 'object' ||
      (requiredVersionCfg?.length ?? 1) < 1
    ) {
      const isAutoObject = typeof requiredVersionCfg === 'object';

      const explicitVersion = isAutoObject
        ? (requiredVersionCfg.version ?? shareObject.version)
        : undefined;
      const resolvedVersion =
        explicitVersion && explicitVersion !== 'auto' ? explicitVersion : undefined;

      // raw already carries the explicit version, if any — no need to pass it again below.
      const raw = resolvedVersion ?? lookupVersion(key, lookup.sources);

      shareObject.requiredVersion = publishedRequiredVersion(
        raw,
        key,
        folderOf(lookup, key),
        repo,
        isAutoObject && requiredVersionCfg.range ? { range: requiredVersionCfg.range } : undefined
      );

      // The declared range's floor, not the installed version: only a fallback where none is installed.
      shareObject.version = raw.replace(/^\D*/, '');
    }

    if (typeof shareObject.includeSecondaries === 'undefined') {
      shareObject.includeSecondaries = true;
    }

    if (shareObject.includeSecondaries) {
      includeSecondaries = shareObject.includeSecondaries;
      delete shareObject.includeSecondaries;
      if (typeof includeSecondaries === 'object' && includeSecondaries.keepAll) {
        shareObject.includeSecondaries = true;
      }
    }

    result[key] = shareObject;

    // Only a package root has exports of its own; a sub-path would get the root's appended to it.
    if (includeSecondaries && key === inferPackageFromSecondary(key)) {
      const folder = folderOf(lookup, key);
      const libPackageJson = findDepPackageJson(key, folder, repo);

      if (!libPackageJson) {
        logger.warn(
          `Could not find ${key} in any node_modules above ${folder}; its secondary entry points are not shared. Install it, or set includeSecondaries: false for it.`
        );
        continue;
      }

      const libPath = path.dirname(libPackageJson);

      const secondaries = getSecondaries(
        io,
        includeSecondaries,
        libPath,
        key,
        shareObject,
        preparedSkipList
      );
      if (secondaries) {
        addSecondaries(secondaries, result);
      }
    }
  }

  return result as ResolvedSharedExternalsConfig;
}
