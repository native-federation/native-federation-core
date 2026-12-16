import type { ArtifactInfo, FederationInfo } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import { assembleFederationInfo } from './assemble-federation-info.js';
import { assertNoChunkNameCollision, withPublishedChunks } from '../output/published-chunks.js';
import { collectOutputFiles } from '../cache/federation-cache.js';
import { validateBareImports } from '../output/validate-bare-imports.js';
import { validateOutputFiles } from '../output/validate-output-files.js';
import { writeFederationOutputs } from '../output/write-federation-outputs.js';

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
  validateOutputFiles(fedOptions, published, outputFiles);
  validateBareImports(config, fedOptions, published, outputFiles, { fullReport });
  writeFederationOutputs(published, fedOptions);
  return published;
}
