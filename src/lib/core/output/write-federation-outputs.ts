import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import { type DenseFederationInfo, writeFederationInfo } from './write-federation-info.js';
import { writeImportMapCore } from './write-import-map.js';
import { allChunkImports } from './chunk-maps.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';

export function writeFederationOutputs(
  federationInfo: DenseFederationInfo,
  fedOptions: NormalizedFederationOptions
): void {
  writeFederationInfo(federationInfo, fedOptions);
  writeImportMapCore(nodeIo, importsOf(federationInfo), fedOptions, federationInfo.integrity);
}

function importsOf(info: DenseFederationInfo): Record<string, string> {
  const imports: Record<string, string> = {};
  for (const record of info.shared) Object.assign(imports, record.entries);
  // A relative chunk import resolves without the import map.
  for (const [specifier, file] of allChunkImports(info)) {
    if (!specifier.startsWith('./')) imports[specifier] = file;
  }
  return imports;
}
