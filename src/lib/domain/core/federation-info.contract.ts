export interface FederationInfo {
  $version?: string;
  name: string;
  /**
   * The bare name this build's chunks are imported under (`chunkNames.importPrefix`), not the
   * file prefix. It describes the built files, so a hook must not rewrite it.
   */
  chunkImportPrefix: string;
  exposes: ExposesInfo[];
  shared: Array<SharedInfo | DenseSharedInfo>;
  integrity?: IntegrityMap;
  buildNotificationsEndpoint?: string;
}

export type DenseSharedInfo = Omit<SharedInfo, 'outFileName'> & {
  entries: Record<string, string>;
  chunks?: ChunkFiles;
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
 * The chunk files an owner reaches, each a base name imported as
 * `<chunkImportPrefix>/<file without /\.(m|c)?js$/>`, under the prefix of the remote that built
 * it. `initial` is the static closure, `lazy` the rest; each list sorted, the two disjoint, an
 * empty one omitted. See docs/architecture/chunks.md.
 */
export type ChunkFiles = { initial?: string[]; lazy?: string[] };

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
  chunks?: ChunkFiles;
  element?: string;
  dev?: {
    entryPoint: string;
  };
}

export interface ArtifactInfo {
  exposes: ExposesInfo[];
  integrity?: IntegrityMap;
  outputFiles?: OutputFile[];
}
