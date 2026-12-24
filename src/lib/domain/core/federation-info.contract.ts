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
  /** Who imports what, for devtools; `features.importGraph` adds it. Its shape may change in a minor. */
  graph?: ImportGraph;
}

export interface ImportGraph {
  /** One item per bundle: each script's file name -> what it imports. */
  bundles: Record<string, FileImports>[];
  /**
   * What the built files can hide, by name; empty ones are left out. An entry point of a shared or
   * mapping package -> the entry points of its own package it imports, and a file of the adapter's
   * `entryPoints`, relative to the workspace -> every name it imports.
   */
  sources: Record<string, string[]>;
}

/** The specifiers a built script imports, as written; a list with none is left out. */
export interface FileImports {
  static?: string[];
  dynamic?: string[];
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
