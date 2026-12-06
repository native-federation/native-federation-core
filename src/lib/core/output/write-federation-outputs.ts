import type { ArtifactInfo } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { DenseFederationInfo } from './densify-externals.js';
import { writeFederationInfo } from './write-federation-info.js';
import { writeImportMapCore } from './write-import-map.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';

// The import map takes the flat shared records, not `federationInfo.shared`: a dense group has no
// import-map representation, every specifier needs its own entry.
export function writeFederationOutputs(
  federationInfo: DenseFederationInfo,
  fedOptions: NormalizedFederationOptions,
  artifactInfo: Pick<ArtifactInfo, 'mappings'>,
  importPrefix: string
): void {
  writeFederationInfo(federationInfo, fedOptions);
  writeImportMapCore(
    nodeIo,
    {
      externals: [...fedOptions.federationCache.shared, ...artifactInfo.mappings],
      chunks: chunkFiles(federationInfo),
    },
    fedOptions,
    federationInfo.integrity,
    importPrefix
  );
}

function chunkFiles({ exposes, shared }: DenseFederationInfo): string[] {
  const files = [...exposes, ...shared].flatMap(owner =>
    Object.values(owner.chunks ?? {}).map(c => c.file)
  );
  return [...new Set(files)];
}
