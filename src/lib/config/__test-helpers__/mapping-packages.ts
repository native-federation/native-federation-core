import * as path from 'path';
import type {
  MappingPackageConfig,
  NormalizedSharedMappingsConfig,
} from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { groupMappingPackages, mappingEntryOf } from '../select-mappings.js';
import { versionMappingPackages, type VersionedMappingPackage } from '../mapping-version.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { matchesName } from '../../utils/path-patterns.js';

// The declared packages; without `entries` a package lists the mappings its key covers, and a
// mapping no package lists is a package of its own.
export type FixturePackages = Record<
  string,
  Omit<MappingPackageConfig, 'entries'> & { entries?: Record<string, string> }
>;

const covered = (mappings: ImportToPath, key: string) =>
  Object.fromEntries(Object.entries(mappings).filter(([specifier]) => matchesName(specifier, key)));

// Where the version step reads; by default one package.json at the disk root, at 1.0.0, so every
// entry point, wherever it sits, finds a version.
export interface VersionSource {
  io: FileReaderPort;
  workspaceRoot: string;
}

// Fixtures build packages through the production steps, never by hand: hand-written records drift
// from their defaults, their package rule and their version lookup. An explicit version goes in
// `requiredVersion`, as a user would write it.
export function versionedMappings(
  mappings: ImportToPath,
  packages: FixturePackages = {},
  { io, workspaceRoot }: VersionSource = atDiskRoot()
): Record<string, VersionedMappingPackage> {
  const withEntries = Object.fromEntries(
    Object.entries(packages).map(([key, pkg]) => [
      key,
      { ...pkg, entries: pkg.entries ?? covered(mappings, key) },
    ])
  );
  const listed = new Set(Object.values(withEntries).flatMap(pkg => Object.keys(pkg.entries)));
  const declared = {
    ...withEntries,
    ...Object.fromEntries(
      Object.entries(mappings)
        .filter(([specifier]) => !listed.has(specifier))
        .map(([specifier, file]) => [specifier, { entries: { [specifier]: file } }])
    ),
  };
  return versionMappingPackages(
    io,
    groupMappingPackages(mappings, mappingEntryOf(declared)),
    workspaceRoot,
    name => name
  );
}

// A build reads the versions again, from the real disk; the pair written here gives it the same two.
export const mappingPackages = (
  ...args: Parameters<typeof versionedMappings>
): NormalizedSharedMappingsConfig =>
  Object.fromEntries(
    Object.entries(versionedMappings(...args)).map(
      ([name, { version, requiredVersion, ...pkg }]) => [
        name,
        { ...pkg, requiredVersion: { version, declared: requiredVersion } },
      ]
    )
  );

function atDiskRoot(): VersionSource {
  const root = path.parse(process.cwd()).root;
  const io = createMemoryIo().setFile(path.join(root, 'package.json'), '{"version":"1.0.0"}');
  return { io, workspaceRoot: root };
}
