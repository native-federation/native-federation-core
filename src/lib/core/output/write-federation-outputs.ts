import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import type { DenseFederationInfo } from './densify-externals.js';
import { writeFederationInfo } from './write-federation-info.js';
import { writeImportMapCore } from './write-import-map.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';

export function writeFederationOutputs(
  federationInfo: DenseFederationInfo,
  fedOptions: NormalizedFederationOptions
): void {
  writeFederationInfo(federationInfo, fedOptions);
  writeImportMapCore(nodeIo, importsOf(federationInfo), fedOptions, federationInfo.integrity);
}

function importsOf({ exposes, shared }: DenseFederationInfo): Record<string, string> {
  const imports: Record<string, string> = {};
  for (const record of shared) Object.assign(imports, record.entries);
  for (const owner of [...exposes, ...shared]) {
    for (const [name, { file }] of Object.entries(owner.chunks ?? {})) imports[name] = file;
  }
  return imports;
}
