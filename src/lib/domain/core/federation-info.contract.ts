export interface FederationInfo {
  $version?: string;
  name: string;
  /** The app's version; `$version` is the format of this file. */
  version?: string;
  exposes: ExposesInfo[];
  shared: SharedInfo[];
  /**
   * The bare name the built code imports each chunk by -> its file, lazy chunks included. Map them
   * in a scope for the URL of the remote that built them, also when another remote uses its
   * packages. Absent when chunk imports are relative (the default) or there are no chunks.
   */
  chunkImports?: Record<string, string>;
  integrity?: IntegrityMap;
  buildNotificationsEndpoint?: string;
  /**
   * Who imports what, by built file name, for devtools; `features.importGraph` adds it. A file that
   * is missing could not be read. Its shape may change in a minor.
   */
  graph?: Record<string, GraphFile>;
}

/** The specifiers a built script imports, as written; a list with none is left out. */
export interface FileImports {
  static?: string[];
  dynamic?: string[];
}

/** A file of `graph`. */
export interface GraphFile extends FileImports {
  /** To group by: the build that wrote the file, one of them if several did. */
  bundle: string;
  /** Set when the adapter reported the file as `kind: 'chunk'`. */
  chunk?: true;
  /**
   * On a lazy chunk of a mapping or exposed bundle: its file name as the adapter reported it, which
   * can show a source file's name.
   */
  name?: string;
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
  /**
   * Every chunk file static imports reach from any of its entries, directly or through other files,
   * sorted: preload them with it. Absent when static imports reach none; it may have lazy ones.
   */
  eagerChunks?: string[];
};

/** @deprecated Renamed to `SharedInfo`. */
export type DenseSharedInfo = SharedInfo;

export type IntegrityMap = Record<string, string>;

// A file the build wrote into the output folder: scripts, their source maps and any other asset.
// Never published as such.
export interface OutputFile {
  /** The base name: adapters write flat into the output folder. */
  fileName: string;
  platform: 'browser' | 'node';
  /** Set when the adapter reported the file as `kind: 'chunk'`. */
  chunk?: true;
  /** On a chunk of a mapping or exposed bundle: the base name the adapter reported. */
  builtAs?: string;
}

export interface ExposesInfo {
  key: string;
  outFileName: string;
  /**
   * Every chunk file static imports reach from it, directly or through other files, sorted: preload
   * them with it. Absent when static imports reach none; it may have lazy ones.
   */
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
