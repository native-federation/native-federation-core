import * as path from 'path';
import { isBuiltin } from 'module';
import type { FederationInfo, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { FederationCache } from '../../domain/core/federation-cache.contract.js';
import { toChunkImport } from '../../domain/core/chunk.js';
import { isScript } from '../../utils/script-file.js';
import { isInSkipList } from '../../config/default-skip-list.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';
import { resolveOutputPath } from '../../utils/output-path.js';
import { readBareImports } from '../../utils/bare-specifier.js';
import { sameStamp, stampOf } from '../../utils/file-stamp.js';
import { matchesExternal } from '../../utils/path-patterns.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { logger } from '../../utils/logger.js';
import { formatList } from '../../utils/format-list.js';

interface UnresolvedImport {
  specifier: string;
  importers: string[];
  reason: string;
}

type ImportScans = NonNullable<FederationCache['importScans']>;
type ImportScan = ImportScans[string];

export interface BareImportScan {
  unresolved: UnresolvedImport[];
  unparsable: { fileName: string; error: string }[];
  scans: ImportScans;
}

// A younger stamp can share a clock tick with the next write (FAT ticks in 2 s): git's racy-index rule.
const RACY_STAMP_MS = 2000;

const reportedSpecifiers = new WeakMap<FederationCache, string>();

export function validateBareImports(
  config: NormalizedFederationConfig,
  fedOptions: NormalizedFederationOptions,
  federationInfo: FederationInfo,
  files: OutputFile[],
  { fullReport }: { fullReport: boolean }
): void {
  const start = process.hrtime();
  const outputDir = resolveOutputPath(fedOptions);
  const { federationCache } = fedOptions;
  const { unresolved, unparsable, scans } = findUnresolvedImportsCore(
    nodeIo,
    outputDir,
    files,
    config,
    federationInfo,
    federationCache.importScans
  );
  federationCache.importScans = scans;
  logger.measure(start, 'Validated the bare imports of the published files.');

  const strict = config.features.strictImports;
  const report = strict ? logger.error : logger.warn;
  for (const { fileName, error } of unparsable) {
    report(`Could not scan '${fileName}': ${error}`);
  }

  // A watch rebuild repeating unchanged warnings buries new ones. Only the specifiers are compared:
  // chunks are named after their content, so an edit renames the importers. A strict build always
  // reports, since it fails.
  const key = unresolved.map(u => u.specifier).join('\n');
  const previous = reportedSpecifiers.get(fedOptions.federationCache);
  reportedSpecifiers.set(fedOptions.federationCache, key);
  if (!strict && !fullReport && key === previous) {
    if (unresolved.length > 0) {
      logger.notice(
        `${unresolved.length} unresolved bare import(s), unchanged since the last build.`
      );
    }
  } else {
    for (const { specifier, importers, reason } of unresolved) {
      report(
        `'${specifier}' will not resolve (imported by ${formatList(importers, 3)}). ${reason}`
      );
    }
  }
  if (!fullReport && previous && !key) logger.info('All bare imports resolve.');

  if (strict && (unresolved.length > 0 || unparsable.length > 0)) {
    const problems: string[] = [];
    if (unresolved.length > 0) {
      problems.push(`${unresolved.length} bare import(s) cannot be resolved from remoteEntry.json`);
    }
    if (unparsable.length > 0) problems.push(`${unparsable.length} file(s) could not be scanned`);
    throw new Error(`${problems.join(' and ')} (features.strictImports). See the errors above.`);
  }
}

// The import map only has exact keys, so a subpath of a shared package resolves only when it is
// declared itself — whatever the bundler was told to keep external.
export function findUnresolvedImportsCore(
  io: FileReaderPort,
  outputDir: string,
  files: OutputFile[],
  config: NormalizedFederationConfig,
  federationInfo: FederationInfo,
  previousScans: ImportScans = {}
): BareImportScan {
  const declared = declaredSpecifiers(federationInfo);
  const scans: ImportScans = {};
  const importersBySpecifier = new Map<string, string[]>();
  const unparsable: BareImportScan['unparsable'] = [];

  for (const file of files.filter(f => isScript(f.fileName))) {
    const filePath = path.join(outputDir, file.fileName);
    // validateOutputFiles has reported it.
    if (!io.exists(filePath)) continue;

    let specifiers: string[];
    try {
      const scanned = scanImports(io, filePath, file.fileName, previousScans[filePath]);
      specifiers = scanned.specifiers;
      if (scanned.keep) scans[filePath] = scanned.keep;
    } catch (e) {
      unparsable.push({ fileName: file.fileName, error: (e as Error).message });
      continue;
    }
    for (const specifier of specifiers) {
      if (declared.has(specifier) || config.externals.some(e => matchesExternal(specifier, e)))
        continue;
      if (file.platform === 'node' && isBuiltin(specifier)) continue;

      const importers = importersBySpecifier.get(specifier) ?? [];
      if (!importers.includes(file.fileName)) importers.push(file.fileName);
      importersBySpecifier.set(specifier, importers);
    }
  }

  const unresolved = [...importersBySpecifier]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([specifier, importers]) => ({
      specifier,
      importers,
      reason: explain(specifier, config, declared),
    }));
  return { unresolved, unparsable, scans };
}

// Stat before reading: a write in between leaves an older stamp, which only misses next time.
function scanImports(
  io: FileReaderPort,
  filePath: string,
  fileName: string,
  previous: ImportScan | undefined
): { specifiers: string[]; keep?: ImportScan } {
  const stat = io.stat(filePath);
  if (!stat || stat.isSymbolicLink) return { specifiers: readBareImports(io, filePath, fileName) };
  if (previous && sameStamp(previous, stat))
    return { specifiers: previous.specifiers, keep: previous };

  const specifiers = readBareImports(io, filePath, fileName);
  if (Date.now() - Math.max(stat.mtimeMs, stat.ctimeMs ?? 0) < RACY_STAMP_MS) return { specifiers };
  // Each lexed specifier is a slice that keeps the whole file's text alive; kept, they need a copy.
  const kept: string[] = JSON.parse(JSON.stringify(specifiers));
  return { specifiers, keep: { ...stampOf(stat), specifiers: kept } };
}

function declaredSpecifiers(federationInfo: FederationInfo): Set<string> {
  const declared = new Set<string>();
  for (const shared of federationInfo.shared) {
    if ('entries' in shared) Object.keys(shared.entries).forEach(key => declared.add(key));
    else declared.add(shared.packageName);
  }
  for (const chunks of Object.values(federationInfo.chunks ?? {})) {
    chunks.forEach(chunk => declared.add(toChunkImport(chunk)));
  }
  return declared;
}

// A shared root decides first: 'process/browser' with 'process' shared is a pruned entry point, not
// a built-in.
function explain(
  specifier: string,
  config: NormalizedFederationConfig,
  declared: ReadonlySet<string>
): string {
  const mapping = Object.values(config.sharedMappings).find(m => specifier.startsWith(m + '/'));
  if (mapping) {
    return `Import the shared mapping '${mapping}' itself, not a subpath.`;
  }

  const root = inferPackageFromSecondary(specifier);
  if (declared.has(root) || root in config.shared) {
    if (isInSkipList(specifier, config.skip)) {
      return `It is in 'skip', but '${root}' is shared: remove it from 'skip'.`;
    }
    return (
      `'${root}' is shared, but not this entry point (pruned, or not exported). ` +
      `Set includeSecondaries: { keepAll: true } on '${root}'.`
    );
  }

  if (isBuiltin(specifier)) {
    const polyfill = specifier === root && !specifier.startsWith('node:');
    return (
      'Node.js built-in in a browser bundle: skip the package that imports it, or build it with ' +
      "platform: 'node'." +
      (polyfill ? ' If it is the npm polyfill, share it.' : '')
    );
  }

  return "Share it, or add it to 'externals'.";
}
