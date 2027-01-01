export interface SharedCacheKey {
  adapter: string;
  options?: Record<string, string | number | boolean>;
}

export interface NFBuildAdapter {
  /** Part of the shared cache key; read before `setup()`, so known when the adapter is created. */
  readonly sharedCacheKey: SharedCacheKey;

  /**
   * Imports the adapter injects itself (a dev client, a polyfill). Core adds these to the config's
   * externals in `init`. Keep entries exact or scoped.
   */
  readonly externals?: readonly string[];

  /**
   * Replaces a context already set up under `name`. Bundles under different names may be set up
   * and built concurrently.
   */
  setup(name: string, options: NFBundleOptions): Promise<void>;

  /**
   * Every file written for the bundle, on a rebuild too, not only the changed ones, and what it
   * was built from. Every listed file is on disk with this build's bytes when the promise
   * resolves: core renames and deletes them next. A rebuild of a mapping or exposed bundle calls
   * build without setup, unless an exposed module's file moved; a full build, also a later one,
   * calls setup first. Core calls build only for a bundle that needs it: one that a change may
   * reach, one that an earlier run did not finish, or a shared one that is not in the cache. A run
   * without a call made no new bundle.
   */
  build(
    name: string,
    opts?: {
      /**
       * Every file changed since this bundle's last successful build. Authoritative: hand it to the
       * bundler, whose own change detection may see nothing. It can name an unedited file, or one
       * the bundle no longer reads: drop what is cached for it, resolved imports included. Left
       * out on a full build, also when `fb.build` got a list, and always for a shared bundle. Keep
       * a cache that bundles share right before each `fb.build`, not here: drop the listed files,
       * or everything without a list.
       */
      modifiedFiles?: string[];
      signal?: AbortSignal;
    }
  ): Promise<NFBundleResult>;

  /** Disposes the context under `name`; without one, every context. */
  dispose(name?: string): Promise<void>;

  /**
   * Shared bundles only. Small JSON, no absolute paths: the cache may be restored into another
   * checkout.
   */
  cacheData?(name: string): unknown | Promise<unknown>;
}

export interface EntryPoint {
  /**
   * The absolute path of the source file on disk, extension included. Symlinks are kept: compare
   * real paths. A file core cannot find keeps the path the config names.
   */
  fileName: string;
  /**
   * A flat file name, unique within the bundle. Core names the files itself, so any name the
   * bundler picks will do once the output's `entry` names this outName.
   */
  outName: string;
}

export type NFBundleKind = 'shared' | 'mapping' | 'exposed';

/**
 * The specifier to rewrite a relative import onto, or `null` to leave it alone. Let the bundler
 * resolve the import and pass the file it finds: from the path as written, core can pick another.
 * Do not ask when it finds none, leaves the import external, or loads the file as something other
 * than a module (`?raw`).
 */
export type MappingImportResolver = (importedFile: string, importerFile: string) => string | null;

/**
 * What one bundle needs. Compile context (tsconfig, dev, watch) and bundler caches belong to the
 * adapter: take them when the adapter is created.
 */
export interface NFBundleOptions {
  kind: NFBundleKind;
  /** Sorted by outName: the order decides how shared code is split into chunks. */
  entryPoints: EntryPoint[];
  /**
   * Read as matchesName does, relative imports too; a match stays as written, never resolved. Drop
   * a slash at the end of a bare name before matching: `buffer/` is `buffer`.
   */
  bareImports: readonly string[];
  /**
   * Mapping and exposed bundles, when the config maps anything; for that bundle only. Call it for
   * the relative imports of every file of this bundle in `modifiedFiles`. Keep the function for the
   * life of the context: core starts its session anew at the start of every run.
   */
  resolveMappingImport?: MappingImportResolver;
  /** Absolute; core creates it, and every output goes flat into it. */
  outdir: string;
  /** Whether the bundle splits shared code into chunks. */
  chunks: boolean;
  /** Set on shared bundles only: the config's platform. */
  platform?: 'browser' | 'node';
}

/** @deprecated Renamed to `NFBundleOptions`. */
export type NFBuildAdapterOptions = NFBundleOptions;

/**
 * `fileName` is absolute and directly in `outdir`: core lists and hashes files by base name. A
 * chunk is a script the entries reach by import, a module only imported dynamically included;
 * anything else is an asset: a source map (paired by `<file>.map`), a web worker and its own split
 * files. Core renames chunks by content and rewrites the imports of them.
 */
export type NFBundleOutput =
  | {
      fileName: string;
      kind: 'entry';
      /** The EntryPoint.outName this file was built from, verbatim. */
      entry: string;
    }
  | { fileName: string; kind: 'chunk' | 'asset' };

export interface NFBundleResult {
  /** Every file the build wrote, once: chunks, source maps and assets included. */
  outputs: NFBundleOutput[];
  /**
   * Absolute paths of every file whose change can change this bundle's output, those plugins read
   * and config files included (the tsconfig `extends` chain too); may be empty.
   */
  inputs: string[];
}

/** @deprecated Renamed to `NFBundleOutput`. */
export type NFBuildAdapterResult = NFBundleOutput;
