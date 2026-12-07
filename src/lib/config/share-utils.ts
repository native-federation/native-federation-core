import * as path from 'path';
import type { PreparedSkipList } from '../domain/config/skip-list.contract.js';
import { findDepPackageJson } from '../utils/package/package-info.js';
import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import { logger } from '../utils/logger.js';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type {
  DependencyConfig,
  ExternalConfigInput,
  IncludeSecondariesOptions,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import type { DependencySource } from './dependency-sources.js';
import { isInferVersion, publishedRequiredVersion } from './version-lookup.js';
import { addSecondaries, getSecondaries } from './secondaries.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import type { SelectedPackages } from './select-packages.js';

// Where a package is looked up: the folder of the package.json that declares it, else `fallback`.
export interface DependencyLookup {
  sources: ReadonlyMap<string, DependencySource>;
  fallback: string;
}

export const folderOf = ({ sources, fallback }: DependencyLookup, key: string): string => {
  const source = sources.get(getPkgFolder(key));
  return source ? path.dirname(source.packageJson) : fallback;
};

// The versions of what the calls selected, then each package's secondaries.
export function sharePackages(
  io: FileReaderPort & GlobPort,
  selected: SelectedPackages,
  lookup: DependencyLookup,
  skip: PreparedSkipList,
  repo: PackageJsonRepository
): Record<string, SharedEntryConfig> {
  const declared: Record<string, ExternalConfigInput> = {};
  for (const [key, { cfg, overridden }] of selected) {
    declared[key] = overridden
      ? cfg
      : { ...cfg, requiredVersion: declaredRequiredVersion(cfg, key, lookup, repo) };
  }
  return shareCore(io, declared, lookup, skip, repo);
}

function declaredRequiredVersion(
  config: ExternalConfigInput,
  key: string,
  lookup: DependencyLookup,
  repo: PackageJsonRepository
): string {
  const requiredVersionCfg = config.requiredVersion;
  const isAutoObject = typeof requiredVersionCfg === 'object';
  if (requiredVersionCfg && requiredVersionCfg !== 'auto' && !isAutoObject) {
    return requiredVersionCfg;
  }
  return publishedRequiredVersion(
    lookup.sources.get(key)!.range,
    key,
    folderOf(lookup, key),
    repo,
    isAutoObject
      ? { range: requiredVersionCfg.range, version: requiredVersionCfg.version ?? config.version }
      : undefined
  );
}

function shareCore(
  io: FileReaderPort & GlobPort,
  configuredShareObjects: Record<string, ExternalConfigInput>,
  lookup: DependencyLookup,
  preparedSkipList: PreparedSkipList,
  repo: PackageJsonRepository
): Record<string, SharedEntryConfig> {
  const shareObjects = { ...configuredShareObjects };

  const result: Record<string, SharedEntryConfig> = {};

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
      // Every key the calls left is declared; normalize checked the names.
      const raw = resolvedVersion ?? lookup.sources.get(getPkgFolder(key))!.range;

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

  return result;
}
