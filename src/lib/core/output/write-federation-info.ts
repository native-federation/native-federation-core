import type {
  DenseSharedInfo,
  FederationInfo,
} from '../../domain/core/federation-info.contract.js';
import * as path from 'path';
import type { FileWriterPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { resolveOutputPath } from '../../utils/output-path.js';

export type DenseFederationInfo = Omit<FederationInfo, 'shared'> & { shared: DenseSharedInfo[] };

export function writeFederationInfoCore(
  io: FileWriterPort,
  federationInfo: FederationInfo,
  fedOptions: NFAdapterOptions
) {
  const metaDataPath = path.join(resolveOutputPath(fedOptions), 'remoteEntry.json');
  io.writeText(metaDataPath, JSON.stringify({ $version: 'v5', ...federationInfo }, null, 2));
}

export function writeFederationInfo(federationInfo: FederationInfo, fedOptions: NFAdapterOptions) {
  writeFederationInfoCore(nodeIo, federationInfo, fedOptions);
}
