import path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { ResolvedMappingPackages } from '../domain/config/federation-config.contract.js';
import type { UnversionedMappingPackage } from './mapping-utils.js';
import { packageSources } from './package-config.js';
import { logger } from '../utils/logger.js';
import { toPosix } from '../utils/path-patterns.js';

// Once per normalize, so every entry of a package publishes one version and a record only reads it.
export function versionMappingPackages(
  io: FileReaderPort,
  packages: Record<string, UnversionedMappingPackage>,
  workspaceRoot: string
): ResolvedMappingPackages {
  return Object.fromEntries(
    Object.entries(packages).map(([name, pkg]) => [
      name,
      { ...pkg, version: explicitVersion(pkg) || lookedUpVersion(io, name, pkg, workspaceRoot) },
    ])
  );
}

function explicitVersion(pkg: UnversionedMappingPackage): string | undefined {
  const required = pkg.requiredVersion;
  // A JS config can pass null, which typeof calls an object.
  const asked = typeof required === 'object' ? required?.version : undefined;
  return asked && asked !== 'auto' ? asked : pkg.version;
}

function lookedUpVersion(
  io: FileReaderPort,
  name: string,
  pkg: UnversionedMappingPackage,
  workspaceRoot: string
): string {
  const source = packageSources(Object.keys(pkg.entryPoints), () => name).get(name)!;
  const file = pkg.entryPoints[source]!;
  const version = getMappingVersionCore(io, file, workspaceRoot);
  if (version) return version;
  const folder = toPosix(path.relative(workspaceRoot, path.dirname(path.resolve(file)))) || '.';
  throw new Error(
    `Shared mapping package '${name}' has no version: no package.json from ${folder} up to the ` +
      "workspace root sets one. Add a version to the library's package.json, or set it with " +
      `.patch(['${name}'], { version }).`
  );
}

export function getMappingVersionCore(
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
        logger.warn(`[getMappingVersion] Failed to parse ${candidate}: ${(err as Error).message}`);
      }
    }
    const parent = path.dirname(dir);
    if (dir === resolvedRoot || parent === dir) return '';
    dir = parent;
  }
}
