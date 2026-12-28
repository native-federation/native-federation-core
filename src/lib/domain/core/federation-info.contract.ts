/** The content of remoteEntry.json; docs/contract.md says what a runtime does with it. */
export interface FederationInfo {
  /** The format of this file; a runtime refuses one it doesn't know. */
  $version: 'v5';
  /** Unique on the page. */
  name: string;
  version?: string;
  exposes: ExposesInfo[];
  /** One record per package. */
  shared: SharedInfo[];
  /**
   * The chunks of each build, by bundle name; `exposed` is the one build of all exposed modules. A
   * package that no row names was built alone, or has nothing to list and there is no `integrity`.
   */
  chunks?: Record<string, BundleChunks>;
  /**
   * The bare name the built code imports each chunk by -> its file, lazy chunks included. Map them
   * in a scope for the URL of the remote that built them, also when another remote uses its
   * packages. Absent when chunk imports are relative (the default) or there are no chunks.
   */
  chunkImports?: Record<string, string>;
  integrity?: IntegrityMap;
  /** Development only: the server-sent events address, relative to this file's folder. */
  buildNotificationsEndpoint?: string;
  /**
   * The file beside this one that says who imports what, for devtools; its content is an
   * `ImportGraph`. Absent when `features.importGraph` is `false`.
   */
  importGraph?: string;
}

/** Lists of chunk files are sorted; an empty one is left out. */
export interface BundleChunks {
  /** Every package (`packageName`) built in this bundle. Absent in `exposed`. */
  packages?: string[];
  /**
   * The chunk files that static imports reach from its packages with `preload`, directly or through
   * other files: preload them with such a package, not with the others.
   */
  eager?: string[];
  /**
   * With `integrity`: the bundle's other scripts, such as lazy chunks and workers. A file that
   * another bundle emits too is left out: its hash is always needed.
   */
  other?: string[];
  /** Only in `exposed`: each module (`key`) -> the chunk files to preload with it. */
  exposes?: Record<string, string[]>;
}

/** The specifiers a built script imports, as written; a list with none is left out. */
export interface FileImports {
  static?: string[];
  dynamic?: string[];
}

/** The content of the `importGraph` file. A minor may add fields; ignore one you don't know. */
export interface ImportGraph {
  /** The entries and chunks of this remote, by file name; what a missing one imports is unknown. */
  files: Record<string, GraphFile>;
  /** What was built together, by bundle name. */
  bundles: Record<string, GraphBundle>;
}

/** One run of the bundler in the `importGraph` file. */
export interface GraphBundle {
  /**
   * Why its files were built together: the `build` its packages or mappings have in the config, or
   * `exposed` for the one build of all exposed modules. A minor may add kinds.
   */
  build: 'package' | 'pool' | 'all' | 'exposed';
  /** Keys of `files`. Two bundles can write the same file. */
  files: string[];
}

/** One built script in the `importGraph` file. */
export interface GraphFile extends FileImports {
  /**
   * Development only, on a lazy chunk of a mapping or exposed bundle: its file name as the adapter
   * reported it, which can show a source file's name.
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
};

/** @deprecated Renamed to `SharedInfo`. */
export type DenseSharedInfo = SharedInfo;

export type IntegrityMap = Record<string, string>;

export interface OutputFile {
  /** The base name: adapters write flat into the output folder. */
  fileName: string;
  platform: 'browser' | 'node';
  chunk?: true;
}

export interface ExposesInfo {
  /** The name a host loads it by, such as './cart'. */
  key: string;
  outFileName: string;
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
