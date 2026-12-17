export interface FederationInfo {
  $version?: string;
  name: string;
  version?: string;
  exposes: ExposesInfo[];
  shared: Array<SharedInfo | DenseSharedInfo>;
  chunks?: Record<string, string[]>;
  integrity?: IntegrityMap;
  buildNotificationsEndpoint?: string;
}

export type DenseSharedInfo = Omit<SharedInfo, 'outFileName'> & { entries: Record<string, string> };

export type SharedInfo = {
  singleton: boolean;
  strictVersion: boolean;
  requiredVersion: string;
  version?: string;
  packageName: string;
  shareScope?: string;
  pool?: string;
  bundle?: string;
  outFileName: string;
  // see docs/architecture/shared-packages.md
  preload?: true;
  dev?: {
    entryPoint: string;
  };
};

export type ChunkInfo = Record<string, string[]>;

// Keyed by the chunk's import name; see docs/architecture/chunks.md
export type ChunkMap = Record<string, { file: string; initial?: true }>;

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
  chunks?: ChunkMap;
  element?: string;
  dev?: {
    entryPoint: string;
  };
}

export interface ArtifactInfo {
  mappings: SharedInfo[];
  exposes: ExposesInfo[];
  chunks?: ChunkInfo;
  integrity?: IntegrityMap;
  outputFiles?: OutputFile[];
}
