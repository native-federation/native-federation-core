/** How core names chunk files and how built code imports them. */
export interface ChunkFilesConfig {
  /** What every chunk's file name starts with: `<prefix><hash>`. Default: `'chunk-'`. */
  prefix?: string;
  /**
   * Whether code imports chunks relatively (`./chunk-x.js`); `false` imports them by bare stem
   * (`chunk-x`) through the import map. Default: `true`.
   */
  relative?: boolean;
}

export const DEFAULT_CHUNK_FILES: Required<ChunkFilesConfig> = {
  prefix: 'chunk-',
  relative: true,
};

export const SCRIPT_EXTENSION = /\.(m|c)?js$/;

// What built code imports a chunk by with `chunkFiles.relative: false`. See docs/architecture/chunks.md.
export function chunkStem(fileName: string): string {
  return fileName.replace(SCRIPT_EXTENSION, '');
}
