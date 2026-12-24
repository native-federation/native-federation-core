import type { ArtifactInfo, FederationInfo } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { assembleFederationInfo } from './assemble-federation-info.js';
import { assertNoChunkNameCollision, withPublishedChunks } from '../output/published-chunks.js';
import { collectOutputFiles } from '../cache/federation-cache.js';
import { importGraphCore } from '../output/import-graph.js';
import { validateBareImports } from '../output/validate-bare-imports.js';
import { validateOutputFiles } from '../output/validate-output-files.js';
import { writeFederationOutputs } from '../output/write-federation-outputs.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { sharedPackageJsonRepository } from '../../utils/package/package-info.js';

export function finalizeFederationBuild(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  artifactInfo: ArtifactInfo,
  { fullReport }: { fullReport: boolean }
): FederationInfo {
  const federationInfo = assembleFederationInfo(config, fedOptions, artifactInfo);
  const outputFiles = collectOutputFiles(fedOptions.federationCache);
  const published = withPublishedChunks(config, fedOptions, outputFiles, federationInfo);
  assertNoChunkNameCollision(config, published);
  validateOutputFiles(fedOptions, outputFiles);
  const imports = validateBareImports(config, fedOptions, published, outputFiles, { fullReport });
  if (config.features.importGraph) {
    const deps = { io: nodeIo, repo: sharedPackageJsonRepository };
    published.graph = importGraphCore(deps, config, fedOptions, imports);
  }
  writeFederationOutputs(published, fedOptions);
  return published;
}
