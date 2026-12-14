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
 * A chunk an owner reaches: the specifier its code imports the chunk by (`./chunk-x.js`, or the
 * bare `chunk-x` under `features.chunksInImportMap`), the chunk's file, and whether it is in the
 * owner's static closure (`'eager'`) or reached only through `import()` (`'lazy'`). A runtime
 * treats a missing `load` as `'lazy'`. An owner's list is sorted by specifier. See
 * docs/architecture/chunks.md.
 */
export type ChunkImport = [specifier: string, file: string, load?: 'eager' | 'lazy'];

export type IntegrityMap = Record<string, string>;

// A file the build wrote into the output folder: scripts, their source maps and any other asset.
// Never published. `fileName` is the base name, since adapters write flat into outdir.
export interface OutputFile {
  fileName: string;
  platform: 'browser' | 'node';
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
