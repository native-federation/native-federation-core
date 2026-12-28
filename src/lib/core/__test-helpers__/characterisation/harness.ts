// Runs today's selection in three stages and projects what it publishes, without an adapter:
//   1. normalizeFederationOptionsCore on a memory io, with a canned workspace scan, so pruning and the
//      transitive lookup run;
//   2. planSharedBundles / planMappingBundles on the normalized config;
//   3. the entry-point and record helpers bundleShared and assembly use.
// `root` is an empty real folder, since the alias file lookup also reads cwd; the files live only
// in the memory io.
import * as path from 'path';
import { vi } from 'vitest';
import { normalizeFederationOptionsCore } from '../../normalize-options.js';
import { withNativeFederation } from '../../../config/with-native-federation.js';
import { getBareImports } from '../../build/get-bare-imports.js';
import { planSharedBundles } from '../../build/shared-bundle-plan.js';
import { sharedVersions } from '../../../config/share-utils.js';
import { versionMappingPackages } from '../../../config/mapping-version.js';
import { planMappingBundles } from '../../build/mapping-bundle-plan.js';
import { packageEntryPoints, packageRecord } from '../../build/shared-record.js';
import { createMemoryIo } from '../../../utils/io/__test-helpers__/memory-io.js';
import { standInFactories } from '../../../config/__test-helpers__/stand-in-providers.js';
import {
  cannedNavigator,
  packagesOnly,
} from '../../../config/__test-helpers__/canned-navigator.js';
import type { ImportEdge } from '../../../domain/core/providers.contract.js';
import { createPackageJsonRepository } from '../../../utils/io/package-json-repository.js';
import { logger } from '../../../utils/logger.js';
import type { FederationConfig } from '../../../domain/config/federation-config.contract.js';
import type { NFAdapterOptions } from '../../../domain/core/federation-options.contract.js';
import type { SharedInfo } from '../../../domain/core/federation-info.contract.js';
import type { Unpublished } from '../../../domain/core/federation-cache.contract.js';
import type { NormalizedSharedDependenciesConfig } from '../../../domain/config/dependency-config.contract.js';
import { helpersFor, type ConfigHelpers } from '../../../config/__test-helpers__/config-helpers.js';

export type Files = Record<string, string>;

// What the navigator reports for one workspace file: the bare packages it imports, and the
// workspace files it imports by specifier (file -> specifier).
export interface ScannedFile {
  packages?: string[];
  files?: Record<string, string>;
}

export interface Row {
  files: Files;
  // Symlink -> its target, both workspace-relative.
  links?: Record<string, string>;
  // Takes the helpers bound to the row's io.
  config: (helpers: ConfigHelpers) => FederationConfig;
  // Entry file -> the files the walk reaches from it. Paths are workspace-relative.
  scan?: Record<string, Record<string, ScannedFile>>;
  options?: Partial<NFAdapterOptions>;
  // The navigator reads the workspace files instead of `scan`.
  read?: boolean;
  // Default: the stand-ins.
  providers?: typeof standInFactories;
}

interface RecordProjection {
  bundle: string;
  version: string | undefined;
  requiredVersion: string | undefined;
  singleton: boolean | undefined;
  strictVersion: boolean | undefined;
  pool?: string;
  preload?: boolean;
}

export interface Projection {
  shared: Record<string, RecordProjection & { entry: string }>;
  mappings: Record<string, RecordProjection & { path: string }>;
  // `externals` holds each bundle's bareImports: the key keeps its old name, so the snapshot
  // stays as it was recorded.
  bundles: Record<string, { platform?: 'browser' | 'node'; chunks: boolean; externals?: string[] }>;
  warnings: string[];
}

// Beside the projection, so rows can assert them without moving a snapshot.
export interface Built {
  projection: Projection;
  // The shared records, each entry mapped to its source file in place of a built one.
  records: SharedInfo[];
  // Mapping specifier -> its mapping package.
  mappingPackageOf: ReadonlyMap<string, string>;
  bareImports: string[];
  unpublished: Readonly<Record<string, Unpublished>>;
  // The normalized shared config, before the build turns it into records.
  shared: NormalizedSharedDependenciesConfig;
}

export type Outcome = Built | { throws: string; warnings: string[] };

export async function characterise(row: Row, root: string): Promise<Outcome> {
  const io = createMemoryIo();
  for (const [file, content] of Object.entries(row.files))
    io.setFile(path.join(root, file), content);
  for (const [link, target] of Object.entries(row.links ?? {}))
    io.setSymlink(path.join(root, link), path.join(root, target));
  const repo = createPackageJsonRepository(io);
  const scrub = (text: string) =>
    text.replace(/\\/g, '/').split(root.replace(/\\/g, '/')).join('<ws>');
  const relative = (file: string) => path.relative(root, file).replace(/\\/g, '/');

  const warnings: string[] = [];
  vi.spyOn(logger, 'warn').mockImplementation(msg => void warnings.push(scrub(String(msg))));
  for (const level of ['info', 'notice', 'debug', 'verbose'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }

  // The canned scan answers for the workspace files; the walk reads the packages.
  const scanned = new Map<string, ImportEdge[]>();
  for (const files of Object.values(row.scan ?? {})) {
    for (const [file, { files: imported = {}, packages = [] }] of Object.entries(files)) {
      scanned.set(path.join(root, file), [
        ...Object.entries(imported).map(([target, specifier]) => ({
          specifier,
          file: path.join(root, target),
          kind: 'value' as const,
        })),
        ...packages.map(specifier => ({ specifier, file: null, kind: 'value' as const })),
      ]);
    }
  }
  const providers = (row.providers ?? standInFactories)(io);

  // The tsconfig lookup also tries cwd; a workspace stands on its own only from its own folder.
  const cwd = process.cwd();
  process.chdir(root);
  let normalized;
  try {
    normalized = await normalizeFederationOptionsCore(
      {
        io,
        loadConfig: async () => withNativeFederation(row.config(helpersFor(io))),
        repo,
      },
      {
        workspaceRoot: root,
        outputPath: 'dist',
        federationConfig: 'federation.config.js',
        tsConfig: 'tsconfig.json',
        cacheRoot: path.join(root, '.cache'),
        navigator: async ctx => {
          const navigator = await providers.navigator(ctx);
          return row.read ? navigator : cannedNavigator(packagesOnly(navigator), scanned);
        },
        analysis: providers.analysis,
        ...row.options,
      }
    );
  } catch (e) {
    return { throws: scrub((e as Error).message), warnings };
  } finally {
    process.chdir(cwd);
  }
  const { config, federationCache } = normalized;

  const bareImports = getBareImports(config);
  const projection: Projection = { shared: {}, mappings: {}, bundles: {}, warnings };
  const records: SharedInfo[] = [];

  for (const plan of planSharedBundles(config, bareImports)) {
    for (const [name, pkg] of Object.entries(plan.packages)) {
      const infos = packageEntryPoints(pkg, repo, plan.platform);
      if (infos.length === 0) continue;
      const entries = Object.fromEntries(
        infos.map(pi => [pi.packageName, relative(pi.entryPoint)])
      );
      const record = packageRecord(name, { ...pkg, ...sharedVersions(name, pkg, repo) }, entries);
      records.push(record);
      for (const [specifier, entry] of Object.entries(entries)) {
        projection.shared[specifier] = { ...projectRecord(plan.bundleName, record), entry };
      }
    }
    projection.bundles[plan.bundleName] = {
      platform: plan.platform,
      chunks: plan.chunks,
      externals: [...plan.bareImports].sort(),
    };
  }

  const mappingPackageOf = new Map<string, string>();
  const versioned = versionMappingPackages(io, config.sharedMappings, root);
  for (const plan of planMappingBundles(config)) {
    for (const [packageName, pkg] of Object.entries(plan.packages)) {
      for (const [specifier, entryPoint] of Object.entries(pkg.entryPoints)) {
        // Keyed by specifier, the projection would hide a second record of one import.
        if (mappingPackageOf.has(specifier)) {
          throw new Error(`Mapping '${specifier}' is published twice`);
        }
        mappingPackageOf.set(specifier, packageName);
        projection.mappings[specifier] = {
          ...projectRecord(
            plan.bundleName,
            packageRecord(packageName, versioned[packageName]!, {})
          ),
          path: relative(entryPoint),
        };
      }
    }
    projection.bundles[plan.bundleName] = { chunks: plan.chunks };
  }

  return {
    projection,
    records,
    mappingPackageOf,
    bareImports,
    unpublished: federationCache.unpublished ?? {},
    shared: config.shared,
  };
}

function projectRecord(bundle: string, record: SharedInfo): RecordProjection {
  return {
    bundle,
    version: record.version,
    requiredVersion: record.requiredVersion,
    singleton: record.singleton,
    strictVersion: record.strictVersion,
    ...(record.pool && { pool: record.pool }),
    ...(record.preload && { preload: true }),
  };
}

export function projected(outcome: Outcome): Projection {
  if ('throws' in outcome) throw new Error(`Expected a projection, got: ${outcome.throws}`);
  return outcome.projection;
}
