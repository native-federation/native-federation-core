import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import { type DenseFederationInfo, writeFederationInfo } from './write-federation-info.js';
import { writeImportMapCore } from './write-import-map.js';
import { chunkImportsOf } from './chunk-maps.js';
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
  for (const [name, file] of chunkImportsOf(info)) imports[name] = file;
  return imports;
}
