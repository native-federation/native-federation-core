export const CHUNK_PREFIX = '@nf-internal';
export const CHUNK_FILE_PREFIX = 'chunk-';

// How core names chunks, defaults filled in.
export interface ChunkNames {
  /** The bare name chunks are imported under. Default: `'@nf-internal'`. */
  importPrefix: string;
  /** What every chunk's file name starts with: `<filePrefix><hash>`. Default: `'chunk-'`. */
  filePrefix: string;
}

export const DEFAULT_CHUNK_NAMES: ChunkNames = {
  importPrefix: CHUNK_PREFIX,
  filePrefix: CHUNK_FILE_PREFIX,
};

export const SCRIPT_EXTENSION = /\.(m|c)?js$/;

export function toChunkImport(fileName: string, prefix: string = CHUNK_PREFIX): string {
  if (fileName.startsWith('./')) {
    fileName = fileName.slice(2);
  }

  const packageName = fileName.replace(SCRIPT_EXTENSION, '');
  return prefix + '/' + packageName;
}
