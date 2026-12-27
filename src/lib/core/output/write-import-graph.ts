import * as path from 'path';
import type { GraphFile } from '../../domain/core/federation-info.contract.js';
import type { FileReaderPort, FileWriterPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import { resolveOutputPath } from '../../utils/output-path.js';

export const IMPORT_GRAPH_FILE = 'nf-graph.json';

const graphPath = (fedOptions: NFAdapterOptions) =>
  path.join(resolveOutputPath(fedOptions), IMPORT_GRAPH_FILE);

export function writeImportGraphCore(
  io: FileWriterPort,
  graph: Record<string, GraphFile>,
  fedOptions: NFAdapterOptions
): void {
  io.writeText(graphPath(fedOptions), JSON.stringify(graph));
}

// One left by an earlier build would be deployed with this one.
export function removeImportGraphCore(
  io: FileReaderPort & FileWriterPort,
  fedOptions: NFAdapterOptions
): void {
  const file = graphPath(fedOptions);
  if (io.exists(file)) io.remove(file);
}
