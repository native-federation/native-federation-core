import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { FederationInfo } from '../../domain/core/federation-info.contract.js';
import { writeFederationInfo } from './write-federation-info.js';
import { writeImportMapCore } from './write-import-map.js';
import { bareChunkImports } from './chunk-maps.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';

export function writeFederationOutputs(
  federationInfo: FederationInfo,
  fedOptions: BuildContext
): void {
  writeFederationInfo(federationInfo, fedOptions);
  writeImportMapCore(nodeIo, importsOf(federationInfo), fedOptions, federationInfo.integrity);
}

function importsOf(info: FederationInfo): Record<string, string> {
  const imports: Record<string, string> = {};
  for (const record of info.shared) Object.assign(imports, record.entries);
  for (const [specifier, file] of bareChunkImports(info)) imports[specifier] = file;
  return imports;
}
