import * as path from 'path';
import type { ArtifactInfo, FederationInfo } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { assembleFederationInfo } from './assemble-federation-info.js';
import {
  assertNoChunkNameCollision,
  chunkImportsOf,
  chunksByBundle,
} from '../output/published-chunks.js';
import { collectOutputFiles, filesByBundle } from '../cache/federation-cache.js';
import { importGraph, IMPORT_GRAPH_FILE } from '../output/import-graph.js';
import { validateBareImports } from '../output/validate-bare-imports.js';
import { validateImportedNames } from '../output/validate-imported-names.js';
import { validateOutputFiles } from '../output/validate-output-files.js';
import { writeFederationOutputs } from '../output/write-federation-outputs.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { resolveOutputPath } from '../../utils/output-path.js';

export function finalizeFederationBuild(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  artifactInfo: ArtifactInfo,
  { fullReport }: { fullReport: boolean }
): FederationInfo {
  const published = assembleFederationInfo(config, fedOptions, artifactInfo);
  const outputFiles = collectOutputFiles(fedOptions.federationCache);
  const chunkImports = config.chunkFiles.relative ? {} : chunkImportsOf(outputFiles);
  if (Object.keys(chunkImports).length > 0) published.chunkImports = chunkImports;
  assertNoChunkNameCollision(config, published);
  validateOutputFiles(fedOptions, outputFiles);
  const imports = validateBareImports(config, fedOptions, published, outputFiles, { fullReport });
  if (fullReport) validateImportedNames(config, fedOptions, published, Object.keys(imports));
  const bundles = filesByBundle(fedOptions.federationCache);
  const chunks = chunksByBundle(config, bundles, published, imports);
  if (Object.keys(chunks).length > 0) published.chunks = chunks;
  const graphFile = path.join(resolveOutputPath(fedOptions), IMPORT_GRAPH_FILE);
  if (config.features.importGraph) {
    published.importGraph = IMPORT_GRAPH_FILE;
    const graph = importGraph(config, fedOptions, published, outputFiles, imports);
    nodeIo.writeText(graphFile, JSON.stringify(graph));
  } else if (nodeIo.exists(graphFile)) {
    // Left by an earlier build, it would be deployed with this one.
    nodeIo.remove(graphFile);
  }
  writeFederationOutputs(published, fedOptions);
  return published;
}
