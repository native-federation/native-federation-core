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

// Where the version step reads: the fixture's own files, or one package.json at the disk root, so
// every entry point, wherever it sits, finds that version.
export type VersionSource = { io: FileReaderPort; workspaceRoot: string } | { version: string };

// Fixtures build packages through the production steps, never by hand: hand-written records drift
// from their defaults, their package rule and their version lookup. An explicit version goes in the
// cfg, as a user would write it.
export function mappingPackages(
  mappings: ImportToPath,
  { sharedMappingsConfig = {}, sharedMappingPackages }: MappingTables = {},
  source: VersionSource = { version: '1.0.0' }
): ResolvedMappingPackages {
  const { io, workspaceRoot } = 'version' in source ? atDiskRoot(source.version) : source;
  return versionMappingPackages(
    io,
    resolveMappingPackages(mappings, { sharedMappingsConfig, sharedMappingPackages }),
    workspaceRoot
  );
}

function atDiskRoot(version: string): { io: FileReaderPort; workspaceRoot: string } {
  const root = path.parse(process.cwd()).root;
  const io = createMemoryIo().setFile(path.join(root, 'package.json'), JSON.stringify({ version }));
  return { io, workspaceRoot: root };
}
