import path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type {
  NormalizedMappingPackage,
  NormalizedSharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { RequiredVersionConfig } from '../domain/config/dependency-config.contract.js';
import { packageSources } from './package-config.js';
import { exactVersion, pinOf, resolveVersions, type Versions } from './required-version.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { logger } from '../utils/logger.js';
import { toPosix } from '../utils/path-patterns.js';

export type UnversionedMappingPackage = Omit<
  NormalizedMappingPackage,
  'version' | 'requiredVersion'
> & {
  version?: string;
  requiredVersion?: string | RequiredVersionConfig;
};

// Once per normalize, so every entry of a package publishes one version and a record only reads it.
export function versionMappingPackages(
  io: FileReaderPort,
  packages: Record<string, UnversionedMappingPackage>,
  workspaceRoot: string,
  // The name a `.patch` takes, which for a match of a `*` key is that key.
  patchName: (name: string) => string
): NormalizedSharedMappingsConfig {
  const versioned: NormalizedSharedMappingsConfig = {};
  const versionless: Array<[name: string, folder: string]> = [];
  for (const [name, { requiredVersion, version, ...pkg }] of Object.entries(packages)) {
    const asked = { requiredVersion, version };
    const versions = versionsNow(io, name, { ...pkg, asked }, workspaceRoot);
    if (versions) versioned[name] = { ...pkg, asked, ...versions };
    else versionless.push([name, relativeFolder(sourceFile(name, pkg), workspaceRoot)]);
  }
  if (versionless.length > 0) throw versionlessError(versionless, patchName(versionless[0]![0]));
  return versioned;
}

// Before the mapping bundles run. One that lost its version keeps the last until a restart names it.
export function rereadMappingVersions(
  io: FileReaderPort,
  mappings: NormalizedSharedMappingsConfig,
  workspaceRoot: string
): void {
  for (const [name, pkg] of Object.entries(mappings)) {
    if (pkg.asked) Object.assign(pkg, versionsNow(io, name, pkg, workspaceRoot));
  }
}

function versionsNow(
  io: FileReaderPort,
  name: string,
  { asked = {}, ...pkg }: Pick<NormalizedMappingPackage, 'asked' | 'entryPoints'>,
  workspaceRoot: string
): Versions | undefined {
  const { requiredVersion = 'auto', version } = asked;
  // A written version is checked even when an override wins over it.
  const written = version === undefined ? undefined : exactMappingVersion(name, version);
  const provided =
    pinOf(name, requiredVersion) ??
    written ??
    libraryVersion(name, io, sourceFile(name, pkg), workspaceRoot);
  return provided ? resolveVersions(name, requiredVersion, () => provided) : undefined;
}

const exactMappingVersion = (name: string, value: unknown): string =>
  exactVersion(
    `Shared mapping package '${name}' has version`,
    value,
    "Set an exact version such as '1.2.3' in its package.json or as version, or leave version out."
  );

// '' when no package.json up to the root sets one: the versionless error lists it.
function libraryVersion(
  name: string,
  io: FileReaderPort,
  file: string,
  workspaceRoot: string
): string {
  const read = readMappingVersion(io, file, workspaceRoot);
  return read && exactMappingVersion(name, read);
}

function sourceFile(name: string, pkg: Pick<UnversionedMappingPackage, 'entryPoints'>): string {
  return pkg.entryPoints[packageSources(Object.keys(pkg.entryPoints), () => name).get(name)!]!;
}

function relativeFolder(file: string, workspaceRoot: string): string {
  return toPosix(path.relative(workspaceRoot, path.dirname(path.resolve(file)))) || '.';
}

function versionlessError(
  versionless: Array<[name: string, folder: string]>,
  patchName: string
): Error {
  const lines = versionless.map(([name, folder]) => `- '${name}', read from ${folder}`);
  return new Error(
    'These shared mapping packages have no version: no package.json from their library up to ' +
      `the workspace root sets one.\n${lines.join('\n')}\nAdd a version to the workspace root ` +
      "package.json, which covers all of them, or to each library's, or set one with " +
      `.patch(['${patchName}'], { version }), written after any .package() that groups it.`
  );
}

export function readMappingVersion(
  io: FileReaderPort,
  fileName: string,
  workspaceRoot: string
): string {
  const resolvedRoot = path.resolve(workspaceRoot);
  let dir = path.dirname(path.resolve(fileName));

  while (true) {
    const candidate = path.join(dir, 'package.json');
    if (io.isFile(candidate)) {
      try {
        const json = createPackageJsonRepository(io).readJson(candidate);
        if (typeof json.version === 'string' && json.version) return json.version;
      } catch (err: unknown) {
        logger.warn(`Failed to parse ${candidate}: ${(err as Error).message}`);
      }
    }
    const parent = path.dirname(dir);
    if (dir === resolvedRoot || parent === dir) return '';
    dir = parent;
  }
}
