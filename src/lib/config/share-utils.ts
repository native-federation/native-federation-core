import * as path from 'path';
import type { PreparedSkipList } from '../domain/config/skip-list.contract.js';
import { getPkgFolder } from '../utils/io/package-json-repository.js';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import { logger } from '../utils/logger.js';
import type { FileReaderPort, GlobPort } from '../domain/utils/io-port.contract.js';
import type {
  AutoRequiredOptions,
  DependencyConfig,
  ExternalConfigInput,
  IncludeSecondariesOptions,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import type { DependencySource } from './dependency-sources.js';
import { flooredTilde, isInferVersion, publishedRequiredVersion } from './version-lookup.js';
import semver from 'semver';
import { addSecondaries, getSecondaries } from './secondaries.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import type { SelectedPackages } from './select-packages.js';
import type { PlacedPackages } from './placed-packages.js';

// Where a package is looked up: the folder of the package.json that declares it, else `fallback`;
// a placed package at its own package.json.
export interface DependencyLookup {
  sources: ReadonlyMap<string, DependencySource>;
  fallback: string;
  placed: PlacedPackages;
}

// Each package's own package.json, resolved once and read by every later step.
export type PackageJsonOf = (name: string) => string | null;

const folderOf = ({ sources, fallback }: DependencyLookup, key: string): string => {
  const source = sources.get(getPkgFolder(key));
  return source ? path.dirname(source.packageJson) : fallback;
};

export function packageJsonResolver(
  lookup: DependencyLookup,
  repo: PackageJsonRepository
): PackageJsonOf {
  const byPackage = new Map<string, string | null>(lookup.placed);
  return name => {
    const pkg = getPkgFolder(name);
    if (!byPackage.has(pkg))
      byPackage.set(pkg, repo.findDepPackageJson(pkg, folderOf(lookup, pkg)));
    return byPackage.get(pkg)!;
  };
}

// The versions of what the calls selected, then each package's secondaries.
export function sharePackages(
  io: FileReaderPort & GlobPort,
  selected: SelectedPackages,
  lookup: DependencyLookup & { packageJsonOf: PackageJsonOf },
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
  lookup: DependencyLookup & { packageJsonOf: PackageJsonOf },
  repo: PackageJsonRepository
): string {
  const requiredVersionCfg = config.requiredVersion;
  const isAutoObject = typeof requiredVersionCfg === 'object';
  if (requiredVersionCfg && requiredVersionCfg !== 'auto' && !isAutoObject) {
    return requiredVersionCfg;
  }
  return publishedRequiredVersion(
    lookup.sources.get(key)!.range,
    lookup.packageJsonOf(key),
    repo,
    isAutoObject
      ? { range: requiredVersionCfg.range, version: requiredVersionCfg.version ?? config.version }
      : undefined
  );
}

function shareCore(
  io: FileReaderPort & GlobPort,
  configuredShareObjects: Record<string, ExternalConfigInput>,
  lookup: DependencyLookup & { packageJsonOf: PackageJsonOf },
  preparedSkipList: PreparedSkipList,
  repo: PackageJsonRepository
): Record<string, SharedEntryConfig> {
  const shareObjects = { ...configuredShareObjects };

  const result: Record<string, SharedEntryConfig> = {};
  const warned = new Set<string>();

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
      const range = isAutoObject ? requiredVersionCfg.range : undefined;

      const explicitVersion = isAutoObject
        ? (requiredVersionCfg.version ?? shareObject.version)
        : undefined;
      const resolvedVersion =
        explicitVersion && explicitVersion !== 'auto' ? explicitVersion : undefined;

      // raw already carries the explicit version, if any — no need to pass it again below.
      const raw =
        resolvedVersion ??
        lookup.sources.get(getPkgFolder(key))?.range ??
        placedVersion(key, shareObject.version, range, lookup.packageJsonOf(key)!, repo, warned);

      shareObject.requiredVersion = publishedRequiredVersion(
        raw,
        lookup.packageJsonOf(key),
        repo,
        range ? { range } : undefined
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
      const libPackageJson = lookup.packageJsonOf(key);

      if (!libPackageJson) {
        logger.warn(
          `Could not find ${key} in any node_modules above ${folderOf(lookup, key)}; its secondary entry points are not shared. Install it, or set includeSecondaries: false for it.`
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

// Normalize checked the names, so only a placed package is missing from every source. With a
// range it takes the version as it is, as a protocol value does; without one, the floored `~`.
function placedVersion(
  key: string,
  version: string | undefined,
  range: AutoRequiredOptions['range'],
  packageJson: string,
  repo: PackageJsonRepository,
  warned: Set<string>
): string {
  if (version && version !== 'auto') return version;
  const own = semver.valid(repo.readJson(packageJson)['version']);
  if (!own) {
    throw new Error(
      `Shared package '${key}' is placed at ${packageJson}, which has no version, and no ` +
        `dependencies list declares it. Set its version.`
    );
  }
  if (range) return own;
  const name = inferPackageFromSecondary(key);
  if (!warned.has(name)) {
    warned.add(name);
    logger.warn(
      `Shared package '${name}' is placed with packageJson and no dependencies list declares ` +
        `it, so its required version is taken from its own version. Set requiredVersion to ` +
        `choose the range.`
    );
  }
  return flooredTilde(own);
}
