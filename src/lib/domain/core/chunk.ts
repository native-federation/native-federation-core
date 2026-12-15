import type { NormalizedFederationConfig } from '../config/federation-config.contract.js';

// How core names chunks, defaults filled in.
export interface ChunkNames {
  /** What every chunk's file name starts with: `<filePrefix><hash>`. Default: `'chunk-'`. */
  filePrefix: string;
}

export const DEFAULT_CHUNK_NAMES: ChunkNames = {
  filePrefix: 'chunk-',
};

// The build's chunkNames, and whether chunks are imported by their bare stem.
export interface ChunkNaming extends ChunkNames {
  bareChunks: boolean;
}

export function chunkNamingOf(
  config: Pick<NormalizedFederationConfig, 'chunkNames' | 'features'>
): ChunkNaming {
  return { ...config.chunkNames, bareChunks: config.features.chunksInImportMap };
}

export const SCRIPT_EXTENSION = /\.(m|c)?js$/;

// What built code imports a chunk by under features.chunksInImportMap. See docs/architecture/chunks.md.
export function chunkStem(fileName: string): string {
  return fileName.replace(SCRIPT_EXTENSION, '');
}
