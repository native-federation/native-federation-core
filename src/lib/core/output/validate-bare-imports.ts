import * as path from 'path';
import { isBuiltin } from 'module';
import type {
  FederationInfo,
  FileImports,
  OutputFile,
} from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { FederationCache, Unpublished } from '../../domain/core/federation-cache.contract.js';
import { isScript } from '../../utils/script-file.js';
import { inferPackageFromSecondary, subpathOf } from '../../utils/normalize.js';
import { resolveOutputPath } from '../../utils/output-path.js';
import { allImports, isBare, isRelative, readImports } from '../../utils/bare-specifier.js';
import { sameStamp, stampOf } from '../../utils/file-stamp.js';
import { matchesName } from '../../utils/path-patterns.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { formatList } from '../../utils/format-list.js';

interface UnresolvedImport {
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
  graph: Record<string, FileImports>;
}

type ImportScans = NonNullable<FederationCache['importScans']>;
type ImportScan = ImportScans[string];

// A younger stamp can share a clock tick with the next write (FAT ticks in 2 s): git's racy-index rule.
const RACY_STAMP_MS = 2000;

type FindingKind = 'unresolved' | 'dangling' | 'unparsable';

interface Finding {
  kind: FindingKind;
  message: string;
  // Only findings with a specifier take part in the rebuild suppression key.
  specifier?: string;
}

const reportedSpecifiers = new WeakMap<FederationCache, string>();

export function validateBareImports(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  federationInfo: FederationInfo,
  files: OutputFile[],
  { fullReport }: { fullReport: boolean }
): Record<string, FileImports> {
  const start = process.hrtime();
  const outputDir = resolveOutputPath(fedOptions);
  const { federationCache } = fedOptions;
  const scan = findUnresolvedImportsCore(
    nodeIo,
    outputDir,
    files,
    config,
    federationInfo,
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
  return scan.graph;
}

const PROBLEM: Record<FindingKind, (count: number) => string> = {
  unresolved: n => `${n} bare import(s) cannot be resolved from remoteEntry.json`,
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
    ...unresolved.map(({ specifier, importers, reason }) => ({
      kind: 'unresolved' as const,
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
  federationInfo: FederationInfo,
  unpublished: Readonly<Record<string, Unpublished>> = {},
  previousScans: ImportScans = {}
): BareImportScan {
  const declared = declaredSpecifiers(federationInfo);
  const importersBySpecifier = new Map<string, string[]>();
  const published = new Set(files.map(f => f.fileName));
  const dangling: BareImportScan['dangling'] = [];
  const unparsable: BareImportScan['unparsable'] = [];
  const scans: ImportScans = {};
  const graph: BareImportScan['graph'] = {};

  for (const file of files.filter(f => isScript(f.fileName))) {
    const filePath = path.join(outputDir, file.fileName);
    // validateOutputFiles has reported it.
    if (!io.exists(filePath)) continue;

    let imports: FileImports;
    try {
      const scanned = scanImports(io, filePath, file.fileName, previousScans[filePath]);
      imports = scanned.imports;
      if (scanned.keep) scans[filePath] = scanned.keep;
    } catch (e) {
      unparsable.push({ fileName: file.fileName, error: (e as Error).message });
      continue;
    }
    // A kept scan carries its stamp, which stays out of the graph.
    const { static: eager, dynamic: lazy } = imports;
    graph[file.fileName] = { ...(eager && { static: eager }), ...(lazy && { dynamic: lazy }) };
    const specifiers = allImports(imports);
    for (const specifier of specifiers.filter(isRelative)) {
      // The browser fetches `./x.js?v=1#y` as the file `x.js`.
      const target = path.posix.join(
        path.posix.dirname(file.fileName),
        specifier.replace(/[?#].*$/, '')
      );
      if (!published.has(target)) dangling.push({ importer: file.fileName, specifier });
    }
    for (const specifier of specifiers.filter(isBare)) {
      if (declared.has(specifier)) continue;
      if (config.externals.some(e => matchesName(specifier, e))) continue;
      if (file.platform === 'node' && isBuiltin(specifier)) continue;

      const importers = importersBySpecifier.get(specifier) ?? [];
      if (!importers.includes(file.fileName)) importers.push(file.fileName);
      importersBySpecifier.set(specifier, importers);
    }
  }

  const unresolved = [...importersBySpecifier]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([specifier, importers]): UnresolvedImport => {
      const reason = explain(
        specifier,
        config,
        declared,
        Object.hasOwn(unpublished, specifier) ? unpublished[specifier] : undefined
      );
      return { specifier, importers, reason };
    });
  return { unresolved, dangling, unparsable, scans, graph };
}

// Stat before reading: a write in between leaves an older stamp, which only misses next time.
function scanImports(
  io: FileReaderPort,
  filePath: string,
  fileName: string,
  previous: ImportScan | undefined
): { imports: FileImports; keep?: ImportScan } {
  const stat = io.stat(filePath);
  if (!stat || stat.isSymbolicLink) return { imports: readImports(io, filePath, fileName) };
  if (previous && sameStamp(previous, stat)) return { imports: previous, keep: previous };

  const imports = readImports(io, filePath, fileName);
  if (Date.now() - Math.max(stat.mtimeMs, stat.ctimeMs ?? 0) < RACY_STAMP_MS) return { imports };
  // Each lexed specifier is a slice that keeps the whole file's text alive; kept, they need a copy.
  const kept: FileImports = JSON.parse(JSON.stringify(imports));
  return { imports, keep: { ...stampOf(stat), ...kept } };
}

function declaredSpecifiers(federationInfo: FederationInfo): Set<string> {
  const declared = new Set(Object.keys(federationInfo.chunkImports ?? {}));
  for (const shared of federationInfo.shared) {
    Object.keys(shared.entries).forEach(key => declared.add(key));
  }
  return declared;
}

function explain(
  specifier: string,
  config: NormalizedFederationConfig,
  declared: ReadonlySet<string>,
  unpublished: Unpublished | undefined
): string {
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
