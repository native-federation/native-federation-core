export interface FederationInfo {
  $version?: string;
  name: string;
  exposes: ExposesInfo[];
  shared: Array<SharedInfo | DenseSharedInfo>;
  integrity?: IntegrityMap;
  buildNotificationsEndpoint?: string;
}

export type DenseSharedInfo = Omit<SharedInfo, 'outFileName'> & {
  entries: Record<string, string>;
  chunks?: ChunkImport[];
};

export type SharedInfo = {
  singleton: boolean;
  strictVersion: boolean;
  requiredVersion: string;
  version?: string;
  packageName: string;
  shareScope?: string;
  pool?: string;
  outFileName: string;
  // see docs/architecture/shared-packages.md
  preload?: true;
  dev?: {
    entryPoint: string;
  };
};

/**
 * A chunk an owner reaches: `1` when it is in the owner's static closure (preload it), `0` when it
 * is reached only through `import()`; the chunk's file; and the specifier the built code imports
 * it by, left out when it is `./<file>` (a bare `chunk-x` under `features.chunksInImportMap`).
 * An owner's list is sorted by file. See docs/architecture/chunks.md.
 */
export type ChunkImport = [eager: 0 | 1, file: string, specifier?: string];

export type IntegrityMap = Record<string, string>;

// A file the build wrote into the output folder: scripts, their source maps and any other asset.
// Never published. `fileName` is the base name, since adapters write flat into outdir.
export interface OutputFile {
  fileName: string;
  platform: 'browser' | 'node';
  /** Set when the adapter reported the file as `kind: 'chunk'`. */
  chunk?: true;
}

export interface ExposesInfo {
  key: string;
  outFileName: string;
  chunks?: ChunkImport[];
  element?: string;
  dev?: {
    entryPoint: string;
  };
}

export interface ArtifactInfo {
  exposes: ExposesInfo[];
  integrity?: IntegrityMap;
}
