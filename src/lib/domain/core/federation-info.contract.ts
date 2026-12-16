export interface FederationInfo {
  $version?: string;
  name: string;
  exposes: ExposesInfo[];
  shared: SharedInfo[];
  /**
   * Only with `chunkFiles.relative: false`: the bare name the built code imports each chunk of the
   * remote by, and its file. Relative chunk imports need no import map row.
   */
  chunkImports?: Record<string, string>;
  integrity?: IntegrityMap;
  buildNotificationsEndpoint?: string;
}

export type SharedInfo = {
  singleton: boolean;
  strictVersion: boolean;
  requiredVersion: string;
  version?: string;
  packageName: string;
  shareScope?: string;
  pool?: string;
  // see docs/architecture/shared-packages.md
  preload?: true;
  dev?: {
    entryPoint: string;
  };
  entries: Record<string, string>;
  /** The chunks its files import statically, sorted: fetch them with it. Absent when none. */
  eagerChunks?: string[];
};

/** @deprecated Renamed to `SharedInfo`. */
export type DenseSharedInfo = SharedInfo;

export type IntegrityMap = Record<string, string>;

// A file the build wrote into the output folder: scripts, their source maps and any other asset.
// Never published.
export interface OutputFile {
  /** The base name: adapters write flat into the output folder. */
  fileName: string;
  platform: 'browser' | 'node';
  /** Set when the adapter reported the file as `kind: 'chunk'`. */
  chunk?: true;
}

export interface ExposesInfo {
  key: string;
  outFileName: string;
  /** The chunks its files import statically, sorted: fetch them with it. Absent when none. */
  eagerChunks?: string[];
  element?: string;
  dev?: {
    entryPoint: string;
  };
}

export interface ArtifactInfo {
  exposes: ExposesInfo[];
  integrity?: IntegrityMap;
}
