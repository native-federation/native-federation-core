import * as path from 'path';
import type {
  DeclaredFederationConfig,
  ResolvedMappingPackages,
} from '../../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../../domain/utils/mapped-path.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { resolveMappingPackages } from '../mapping-utils.js';
import { versionMappingPackages } from '../mapping-version.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';

// The declared mapping tables a fixture may set; normalize resolves them away.
type MappingTables = Partial<
  Pick<DeclaredFederationConfig, 'sharedMappingsConfig' | 'sharedMappingPackages'>
>;

// Where the version step reads; by default one package.json at the disk root, at 1.0.0, so every
// entry point, wherever it sits, finds a version.
export interface VersionSource {
  io: FileReaderPort;
  workspaceRoot: string;
}

// Fixtures build packages through the production steps, never by hand: hand-written records drift
// from their defaults, their package rule and their version lookup. An explicit version goes in the
// cfg, as a user would write it.
export function mappingPackages(
  mappings: ImportToPath,
  { sharedMappingsConfig = {}, sharedMappingPackages }: MappingTables = {},
  { io, workspaceRoot }: VersionSource = atDiskRoot()
): ResolvedMappingPackages {
  return versionMappingPackages(
    io,
    resolveMappingPackages(mappings, { sharedMappingsConfig, sharedMappingPackages }),
    workspaceRoot
  );
}

function atDiskRoot(): VersionSource {
  const root = path.parse(process.cwd()).root;
  const io = createMemoryIo().setFile(path.join(root, 'package.json'), '{"version":"1.0.0"}');
  return { io, workspaceRoot: root };
}
