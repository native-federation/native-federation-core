import path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type {
  NormalizedMappingPackage,
  NormalizedSharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import { packageSources } from './package-config.js';
import { logger } from '../utils/logger.js';
import { toPosix } from '../utils/path-patterns.js';

export type UnversionedMappingPackage = Omit<NormalizedMappingPackage, 'version'> & {
  version?: string;
};

// Once per normalize, so every entry of a package publishes one version and a record only reads it.
export function versionMappingPackages(
  io: FileReaderPort,
  packages: Record<string, UnversionedMappingPackage>,
  workspaceRoot: string,
  // The name a `.patch` takes, which for a match of a `*` key is that key.
  patchName: (name: string) => string = name => name
): NormalizedSharedMappingsConfig {
  const versioned: NormalizedSharedMappingsConfig = {};
  const versionless: Array<[name: string, folder: string]> = [];
  for (const [name, pkg] of Object.entries(packages)) {
    const file = sourceFile(name, pkg);
    const version = explicitVersion(pkg) || readMappingVersion(io, file, workspaceRoot);
    if (!version) versionless.push([name, relativeFolder(file, workspaceRoot)]);
    versioned[name] = { ...pkg, version };
  }
  if (versionless.length > 0) throw versionlessError(versionless, patchName(versionless[0]![0]));
  return versioned;
}

function explicitVersion(pkg: UnversionedMappingPackage): string | undefined {
  const required = pkg.requiredVersion;
  // A JS config can pass null, which typeof calls an object.
  const asked = typeof required === 'object' ? required?.version : undefined;
  return asked && asked !== 'auto' ? asked : pkg.version;
}

function sourceFile(name: string, pkg: UnversionedMappingPackage): string {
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
        const json = JSON.parse(io.readText(candidate));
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
