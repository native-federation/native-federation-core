/** Pattern -> every target, absolute. */
export type AliasMap = Readonly<Record<string, readonly string[]>>;

/**
 * The file a specifier names; `null` for an unresolved one and for a package (bare, and resolves
 * into an installed package or not at all). A package linked into `node_modules` counts as
 * installed. An alias to a package's own files or its `@types` still means that package; one that
 * gives an installed file another name (`react` to `preact/compat`) answers the file.
 * `null` also for a `#name` in an installed file: core reads the package's `imports` itself.
 * `./x.js` names `x.ts` where that exists, also beside a built `x.js`. The answer may be a `.d.ts`;
 * core follows it to the script it describes.
 * `fromFile` need not exist, and a specifier may name the file in full (`./file.ts`).
 */
export type Resolve = (specifier: string, fromFile: string) => string | null;

export interface ImportEdge {
  specifier: string;
  /**
   * `'type'` only for what is written as a type: `import type`, a statement whose names are all
   * marked `type` (unless the compiler keeps it), `import('x').T`, `/// <reference>`, and every
   * import of a declaration file. An import that only looks unused is a `'value'`.
   * `'asset'` when the extension, without a query, is that of a stylesheet, JSON or other data
   * file; core still follows one that resolves to a script (`./button.css` for `button.css.ts`).
   * `'type'` wins over `'asset'`.
   * A specifier imported as both type and value gives one edge per kind.
   */
  kind: 'value' | 'type' | 'asset';
}

export interface AnalyzerOptions {
  /** Absolute, in its on-disk spelling. */
  workspaceRoot: string;
}

// Members are properties, not methods, so implementers' parameters are checked strictly.

/**
 * A member throws when it cannot answer, which fails the build; `null`, `[]` and an empty map are
 * answers. Every path a member returns is absolute. One found through a relative import or an alias
 * keeps its symlinks: core compares it with the paths of the mappings. Core corrects separators and
 * letter case; leave them as found.
 */
export interface ModuleAnalyzer {
  /** The aliases of that tsconfig, an absolute path, through `extends`: what `fromTsConfig` reads. */
  aliases: (tsConfig: string) => AliasMap;
  /**
   * `aliases` replace those of the build the analyzer was set up for, `{}` for none; left out, the
   * build's own apply. Its other settings, such as `baseUrl`, always do for a bare import in a
   * workspace file. An exact key wins, then the longest prefix; when none of its targets exists, no
   * other key is tried.
   * What it returns may cache resolutions, never what a file holds: core asks for
   * a new one when the disk may have changed.
   */
  resolver: (aliases?: AliasMap) => Resolve;
  /**
   * Every specifier of the compiled file, in source order: `import()`, `require()`,
   * `import x = require()`, `/// <reference>` and assets included, and the imports the compiler
   * injects (`jsx-runtime`, `tslib`). `[]` for a missing file. Reads the file again on each call.
   */
  imports: (file: string) => readonly ImportEdge[];
  /** Resolves only through `resolve`. May keep parsed files across sessions, never ids or surfaces. */
  session: (roots: readonly string[], resolve: Resolve) => AnalysisSession;
  /**
   * Releases what the analyzer holds: when the builder closes, or its `init` fails. Called again when
   * `close()` is.
   */
  dispose?: () => void | Promise<void>;
}

/**
 * Equal ids are the same binding; never compared across sessions.
 * Every unresolved import is its own binding.
 */
export type BindingId = string;

/** Called from a sync bundler hook. */
export interface AnalysisSession {
  /**
   * Value exports by name; an empty map means none, `null` that they cannot be listed, as for a
   * missing file. Also asked about files outside the roots, which may be `null`.
   * With `complete`, every value export is listed or the answer is `null`, so an `export *` that
   * `resolve` cannot follow makes it `null`.
   */
  exports: (file: string, options: { complete: boolean }) => ReadonlyMap<string, BindingId> | null;
}
