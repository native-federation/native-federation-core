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
 * Workspace code is built for the browser: its bare imports and `#name`s resolve with the `browser`
 * condition, next to those of the tsconfig.
 * `fromFile` need not exist, and a specifier may name the file in full (`./file.ts`).
 */
export type Resolve = (specifier: string, fromFile: string) => string | null;

export interface ImportEdge {
  specifier: string;
  /**
   * `'type'` only for what is written as a type: `import type`, a statement whose names are all
   * marked `type` (unless the compiler keeps it), `import('x').T`, `/// <reference>`, and every
   * import of a declaration file. An import that only looks unused is a `'value'`, and so is one of
   * a stylesheet or data file.
   * A specifier imported as both type and value gives one edge per kind.
   */
  kind: 'value' | 'type';
  /** Set for an `import()`, which may run its file later or never. Imported both ways: two edges. */
  dynamic?: boolean;
}

/** One export of a file, as the file itself writes it. One name may have a value and a type entry. */
export type ExportEntry =
  /**
   * A value declared here as `local`. An expression has a `local` no declaration can have.
   * `export default x` is what `export { x as default }` is, unless `x` is a `let` or `var` of this
   * file: then it is an expression, which keeps the value of that moment.
   */
  | { name: string; local: string }
  /** Also for an `import` and an `export` apart; `imported: '*'` is the whole module. */
  | { name: string; from: string; imported: string }
  /**
   * The compiled file does not export the name: a type, or an `export declare`. Without this entry
   * core takes the name for missing, declines and warns.
   * A `declare` that an export list or `export default` names is a value, as compilers may keep it.
   */
  | { name: string; type: true }
  /** The specifier of an `export * from`; an `export type * from` has no entry. */
  | { star: string };

export interface AnalyzerOptions {
  /** Absolute, in its on-disk spelling. */
  workspaceRoot: string;
}

// Members are properties, not methods, so implementers' parameters are checked strictly.

/**
 * A member throws when it cannot answer, which fails the build; `null`, `[]` and an empty map are
 * answers. Every path a member returns is absolute. One found through a relative import or an alias
 * keeps its symlinks: core compares it with the paths of the mappings. Core corrects separators and,
 * in workspace files, letter case; leave them as found.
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
  /**
   * What this one file exports; core follows the names into other files. Never a partial list: `null`
   * for a missing file, a syntax error, `export =`, a `.d.cts` or a file that is no ES module.
   * In a declaration file every `declare` is a value, and without an export list all it declares is
   * exported. In doubt a value, since a value called a type goes missing. May keep an answer, but
   * only for the same text.
   */
  exports: (file: string) => readonly ExportEntry[] | null;
  /**
   * Whether a file has nothing but imports, re-exports and types, so that skipping it loses no code
   * but what it imports. `false` when in doubt, as for a missing file or one with a syntax error. May keep an answer,
   * but only for the same text.
   */
  onlyForwards: (file: string) => boolean;
  /**
   * Releases what the analyzer holds: when the builder closes, or its `init` fails. Called again when
   * `close()` is.
   */
  dispose?: () => void | Promise<void>;
}
