export const CHUNK_FILE_PREFIX = 'chunk-';

// How core names chunks, defaults filled in.
export interface ChunkNames {
  /** What every chunk's file name starts with: `<filePrefix><hash>`. Default: `'chunk-'`. */
  filePrefix: string;
}

export const DEFAULT_CHUNK_NAMES: ChunkNames = {
  filePrefix: CHUNK_FILE_PREFIX,
};

export const SCRIPT_EXTENSION = /\.(m|c)?js$/;

// What built code imports a chunk file by: `./x.js`, or its stem `x` under
// features.chunksInImportMap. See docs/architecture/chunks.md.
export function chunkSpecifier(fileName: string, bare: boolean): string {
  return bare ? fileName.replace(SCRIPT_EXTENSION, '') : `./${fileName}`;
}
