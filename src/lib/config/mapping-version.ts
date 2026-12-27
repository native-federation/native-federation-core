import path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type {
  NormalizedMappingPackage,
  NormalizedSharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { Versions } from '../domain/config/dependency-config.contract.js';
import { packageSources } from './package-config.js';
import { exactVersion, pinOf, resolveVersions } from './required-version.js';
import { readInstalled } from './share-utils.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { toPosix } from '../utils/path-patterns.js';

export type VersionedMappingPackage = Omit<NormalizedMappingPackage, keyof Versions> & Versions;

// At init to refuse a config early, and for every remoteEntry.json: a record names the version now.
export function versionMappingPackages(
  io: FileReaderPort,
  packages: NormalizedSharedMappingsConfig,
  workspaceRoot: string,
  // The name a `.patch` takes, which for a match of a `*` key is that key.
  patchName: (name: string) => string = name => name
): Record<string, VersionedMappingPackage> {
  const versioned: Record<string, VersionedMappingPackage> = {};
  const versionless: Array<[name: string, folder: string]> = [];
  for (const [name, pkg] of Object.entries(packages)) {
    const { requiredVersion = 'auto', version } = pkg;
    const file = sourceFile(name, pkg);
    // A written version is checked even when an override wins over it.
    const written = version === undefined ? undefined : exactMappingVersion(name, version);
    const provided =
      pinOf(name, requiredVersion) ?? written ?? libraryVersion(name, io, file, workspaceRoot);
    if (!provided) versionless.push([name, relativeFolder(file, workspaceRoot)]);
    else versioned[name] = { ...pkg, ...resolveVersions(name, requiredVersion, () => provided) };
  }
  if (versionless.length > 0) throw versionlessError(versionless, patchName(versionless[0]![0]));
  return versioned;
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

function sourceFile(name: string, pkg: Pick<NormalizedMappingPackage, 'entryPoints'>): string {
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
      const { version } = readInstalled(createPackageJsonRepository(io), candidate);
      if (typeof version === 'string' && version) return version;
    }
    const parent = path.dirname(dir);
    if (dir === resolvedRoot || parent === dir) return '';
    dir = parent;
  }
}
