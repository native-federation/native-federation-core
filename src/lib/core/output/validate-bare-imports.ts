import * as path from 'path';
import { isBuiltin } from 'module';
import type { OutputFile } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { FederationCache, Unpublished } from '../../domain/core/federation-cache.contract.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import { isScript } from '../../utils/script-file.js';
import { inferPackageFromSecondary, subpathOf } from '../../utils/normalize.js';
import { resolveOutputPath } from '../../utils/output-path.js';
import { readImports } from '../../utils/bare-specifier.js';
import { sameStamp, stampOf } from '../../utils/file-stamp.js';
import { matchesName } from '../../utils/path-patterns.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { formatList } from '../../utils/format-list.js';

interface UnresolvedImport {
  kind: 'unresolved' | 'unlisted-chunk';
  specifier: string;
  importers: string[];
  reason: string;
}

export interface BareImportScan {
  unresolved: UnresolvedImport[];
  // A relative import that names no published file: the browser would 404 on it.
  dangling: { importer: string; specifier: string }[];
  unparsable: { fileName: string; error: string }[];
  scans: ImportScans;
}

type ImportScans = NonNullable<FederationCache['importScans']>;
type ImportScan = ImportScans[string];
type Imports = ReturnType<typeof readImports>;

// A younger stamp can share a clock tick with the next write (FAT ticks in 2 s): git's racy-index rule.
const RACY_STAMP_MS = 2000;

type FindingKind = UnresolvedImport['kind'] | 'dangling' | 'unparsable';

interface Finding {
  kind: FindingKind;
  message: string;
  // Only findings with a specifier take part in the rebuild suppression key.
  specifier?: string;
}

const reportedSpecifiers = new WeakMap<FederationCache, string>();

export function validateBareImports(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  federationInfo: DenseFederationInfo,
  files: OutputFile[],
  { fullReport }: { fullReport: boolean }
): void {
  const start = process.hrtime();
  const outputDir = resolveOutputPath(fedOptions);
  const { federationCache } = fedOptions;
  const scan = findUnresolvedImportsCore(
    nodeIo,
    outputDir,
    files,
    config,
    federationInfo,
    config.chunkNames.importPrefix,
    federationCache.unpublished,
    federationCache.importScans
  );
  federationCache.importScans = scan.scans;
  logger.measure(start, 'Validated the bare imports of the published files.');

  // see docs/architecture/published-imports.md
  const strict = config.features.strictImports;
  const fails = (kind: FindingKind) => fullReport && (strict || kind !== 'unresolved');

  const findings = toFindings(scan);
  const key = findings.flatMap(f => f.specifier ?? []).join('\n');
  const previous = reportedSpecifiers.get(fedOptions.federationCache);
  reportedSpecifiers.set(fedOptions.federationCache, key);
  const unchanged = !fullReport && key === previous;

  let quieted = 0;
  for (const finding of findings) {
    if (fails(finding.kind)) logger.error(finding.message);
    else if (unchanged && finding.specifier !== undefined) quieted++;
    else logger.warn(finding.message);
  }
  if (quieted > 0) {
    logger.notice(`${quieted} finding(s) unchanged since the last build.`);
  }
  if (!fullReport && previous && findings.length === 0) logger.info('All bare imports resolve.');

  const problems = (Object.keys(PROBLEM) as FindingKind[]).flatMap(kind => {
    if (!fails(kind)) return [];
    const count = findings.filter(f => f.kind === kind).length;
    const tag =
      kind === 'unresolved' ? ' (features.strictImports; set it to false to only warn)' : '';
    return count > 0 ? [PROBLEM[kind](count) + tag] : [];
  });
  if (problems.length > 0) {
    throw new Error(`${problems.join(' and ')}. See the errors above.`);
  }
}

const PROBLEM: Record<FindingKind, (count: number) => string> = {
  unresolved: n => `${n} bare import(s) cannot be resolved from remoteEntry.json`,
  'unlisted-chunk': n => `${n} chunk(s) not listed in remoteEntry.json`,
  dangling: n => `${n} relative import(s) name no published file`,
  unparsable: n => `${n} file(s) could not be scanned`,
};

function toFindings({ unresolved, dangling, unparsable }: BareImportScan): Finding[] {
  return [
    ...dangling.map(({ importer, specifier }) => ({
      kind: 'dangling' as const,
      specifier: `${importer} ${specifier}`,
      message:
        `'${importer}' imports '${specifier}', which names no published file. The build adapter ` +
        'did not report it, or a rename missed the import; report this to your build adapter.',
    })),
    ...unparsable.map(({ fileName, error }) => ({
      kind: 'unparsable' as const,
      message:
        `Could not scan '${fileName}': ${error}. ` +
        'Core reads only ESM; report this to your build adapter.',
    })),
    ...unresolved.map(({ kind, specifier, importers, reason }) => ({
      kind,
      specifier,
      message: `'${specifier}' will not resolve (imported by ${formatList(importers, 3)}). ${reason}`,
    })),
  ];
}

// The import map only has exact keys, so a subpath of a shared package resolves only when it is
// declared itself — whatever the bundler was told to keep bare.
export function findUnresolvedImportsCore(
  io: FileReaderPort,
  outputDir: string,
  files: OutputFile[],
  config: NormalizedFederationConfig,
  federationInfo: DenseFederationInfo,
  importPrefix: string,
  unpublished: Readonly<Record<string, Unpublished>> = {},
  previousScans: ImportScans = {}
): BareImportScan {
  const declared = declaredSpecifiers(federationInfo);
  const isChunkImport = (specifier: string) => specifier.startsWith(importPrefix + '/');
  const importersBySpecifier = new Map<string, string[]>();
  const published = new Set(files.map(f => f.fileName));
  const dangling: BareImportScan['dangling'] = [];
  const unparsable: BareImportScan['unparsable'] = [];
  const scans: ImportScans = {};

  for (const file of files.filter(f => isScript(f.fileName))) {
    const filePath = path.join(outputDir, file.fileName);
    // validateOutputFiles has reported it.
    if (!io.exists(filePath)) continue;

    let imports: Imports;
    try {
      const scanned = scanImports(io, filePath, file.fileName, previousScans[filePath]);
      imports = scanned.imports;
      if (scanned.keep) scans[filePath] = scanned.keep;
    } catch (e) {
      unparsable.push({ fileName: file.fileName, error: (e as Error).message });
      continue;
    }
    for (const specifier of imports.relative) {
      // The browser fetches `./x.js?v=1#y` as the file `x.js`.
      const target = path.posix.join(
        path.posix.dirname(file.fileName),
        specifier.replace(/[?#].*$/, '')
      );
      if (!published.has(target)) dangling.push({ importer: file.fileName, specifier });
    }
    for (const specifier of imports.bare) {
      if (declared.has(specifier)) continue;
      // Only the owner maps decide a chunk import; see docs/architecture/published-imports.md.
      const userImport = !isChunkImport(specifier);
      if (userImport && config.externals.some(e => matchesName(specifier, e))) continue;
      if (userImport && file.platform === 'node' && isBuiltin(specifier)) continue;

      const importers = importersBySpecifier.get(specifier) ?? [];
      if (!importers.includes(file.fileName)) importers.push(file.fileName);
      importersBySpecifier.set(specifier, importers);
    }
  }

  const unresolved = [...importersBySpecifier]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([specifier, importers]): UnresolvedImport => {
      const kind = isChunkImport(specifier) ? 'unlisted-chunk' : 'unresolved';
      const reason = explain(
        specifier,
        kind,
        config,
        declared,
        Object.hasOwn(unpublished, specifier) ? unpublished[specifier] : undefined
      );
      return { kind, specifier, importers, reason };
    });
  return { unresolved, dangling, unparsable, scans };
}

// Stat before reading: a write in between leaves an older stamp, which only misses next time.
function scanImports(
  io: FileReaderPort,
  filePath: string,
  fileName: string,
  previous: ImportScan | undefined
): { imports: Imports; keep?: ImportScan } {
  const stat = io.stat(filePath);
  if (!stat || stat.isSymbolicLink) return { imports: readImports(io, filePath, fileName) };
  if (previous && sameStamp(previous, stat)) return { imports: previous, keep: previous };

  const imports = readImports(io, filePath, fileName);
  if (Date.now() - Math.max(stat.mtimeMs, stat.ctimeMs ?? 0) < RACY_STAMP_MS) return { imports };
  // Each lexed specifier is a slice that keeps the whole file's text alive; kept, they need a copy.
  const kept: Imports = JSON.parse(JSON.stringify(imports));
  return { imports, keep: { ...stampOf(stat), ...kept } };
}

function declaredSpecifiers(federationInfo: DenseFederationInfo): Set<string> {
  const declared = new Set<string>();
  for (const shared of federationInfo.shared) {
    Object.keys(shared.entries).forEach(key => declared.add(key));
  }
  for (const owner of [...federationInfo.shared, ...federationInfo.exposes]) {
    Object.keys(owner.chunks ?? {}).forEach(key => declared.add(key));
  }
  return declared;
}

function explain(
  specifier: string,
  kind: UnresolvedImport['kind'],
  config: NormalizedFederationConfig,
  declared: ReadonlySet<string>,
  unpublished: Unpublished | undefined
): string {
  if (kind === 'unlisted-chunk') {
    return (
      'No record in remoteEntry.json lists this chunk. Either nothing imports the file that ' +
      'imports it, or the build adapter did not return the chunk. If neither, report it to ' +
      'Native Federation.'
    );
  }

  const mapping = Object.values(config.sharedMappings)
    .flatMap(pkg => Object.keys(pkg.entryPoints))
    .find(m => specifier.startsWith(m + '/'));
  if (mapping) {
    return (
      `Import the shared mapping '${mapping}' itself, not a subpath, or give the subpath a ` +
      'paths key of its own and publish it.'
    );
  }

  // A shared root decides before the built-in check: 'process/browser' with 'process' shared is a
  // pruned entry point, not a built-in.
  const root = inferPackageFromSecondary(specifier);
  const rootShared =
    Object.hasOwn(config.shared, root) ||
    [...declared].some(key => inferPackageFromSecondary(key) === root);
  if (rootShared || unpublished) return unpublishedReason(specifier, root, unpublished);

  if (isBuiltin(specifier)) {
    const polyfill = specifier === root && !specifier.startsWith('node:');
    return (
      'Node.js built-in in a browser bundle: skip the package that imports it, or set the ' +
      "config's platform: 'node'." +
      (polyfill ? ' If it is the npm polyfill, share it.' : '')
    );
  }

  return "Share it, or add it to 'externals'.";
}

// The walk reached it and recorded why it is not published; without a record, nothing reached it.
function unpublishedReason(
  specifier: string,
  root: string,
  unpublished: Unpublished | undefined
): string {
  const subpath = subpathOf(specifier);
  const by = unpublished?.importer ? ` '${unpublished.importer}' imports it.` : '';
  switch (unpublished?.reason) {
    case 'excluded':
      return (
        `'${root}' is shared, but its secondaries.exclude leaves out '${subpath}'.${by} Remove ` +
        `it from exclude, or stop importing it.`
      );
    case 'unexported':
      return `'${root}' is shared, but its package.json exports do not export '${subpath}'.${by}`;
    case 'unresolved':
      return `'${root}' is shared, but no file resolves '${specifier}'.${by} Check it is installed.`;
    default:
      return (
        `'${root}' is shared, but the import scan did not reach this entry point. Add ` +
        `'${subpath}' to secondaries.include of '${root}'.`
      );
  }
}
