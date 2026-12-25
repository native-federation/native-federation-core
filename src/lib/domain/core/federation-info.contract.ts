/** The content of remoteEntry.json; docs/contract.md says what a runtime does with it. */
export interface FederationInfo {
  /** The format of this file; a runtime refuses one it doesn't know. */
  $version: 'v5';
  /** Unique on the page. */
  name: string;
  /** The app's version. */
  version?: string;
  /** The modules a host can load. */
  exposes: ExposesInfo[];
  /** One record per package. */
  shared: SharedInfo[];
  /**
   * The bare name the built code imports each chunk by -> its file, lazy chunks included. Map them
   * in a scope for the URL of the remote that built them, also when another remote uses its
   * packages. Absent when chunk imports are relative (the default) or there are no chunks.
   */
  chunkImports?: Record<string, string>;
  /** File name to hash. */
  integrity?: IntegrityMap;
  /** Development only: the server-sent events address, relative to this file's folder. */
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
  /** `true`: remotes share one copy. `false`: this remote keeps its own. */
  singleton: boolean;
  /** Keep the own copy when the shared one is outside `requiredVersion`; `false` takes it anyway. */
  strictVersion: boolean;
  /** The range this remote accepts. */
  requiredVersion: string;
  /** The version of these files. */
  version?: string;
  packageName: string;
  /** Share only with records that have the same scope. */
  shareScope?: string;
  /** Packages with the same label must come from the same build. */
  pool?: string;
  /** A hint to fetch it early; see docs/architecture/shared-packages.md. */
  preload?: true;
  dev?: {
    entryPoint: string;
  };
  /** Every import name it publishes -> its file. */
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
// Never published.
export interface OutputFile {
  /** The base name: adapters write flat into the output folder. */
  fileName: string;
  platform: 'browser' | 'node';
  /** Set when the adapter reported the file as `kind: 'chunk'`. */
  chunk?: true;
}

export interface ExposesInfo {
  /** The name a host loads it by, such as './cart'. */
  key: string;
  outFileName: string;
  /**
   * Every chunk file static imports reach from it, directly or through other files, sorted: preload
   * them with it. Absent when static imports reach none; it may have lazy ones.
   */
  eagerChunks?: string[];
  /** The custom element tag it is meant for; for the host, a runtime does nothing with it. */
  element?: string;
  dev?: {
    entryPoint: string;
  };
}

export interface ArtifactInfo {
  exposes: ExposesInfo[];
  integrity?: IntegrityMap;
}
