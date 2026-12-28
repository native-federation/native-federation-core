/** Pattern -> every target, absolute, in the platform's separator. */
export type AliasMap = Readonly<Record<string, readonly string[]>>;

/** An analyzer may cache resolutions, never what a file holds, for the lifetime of one of these. */
export interface ResolveScope {
  /** Used instead of the analyzer's own; `{}` means no aliases. */
  aliases: AliasMap;
}

/** Core's resolve with the scope already bound; a session resolves only through it. */
export type Resolve = (specifier: string, fromFile: string) => string | null;

export interface ImportEdge {
  specifier: string;
  /** Always `resolve(specifier, <the file passed to imports()>, scope)`; platform separator. */
  file: string | null;
  /**
   * `'type'` only when the compiled file drops the import; unsure is `'value'`. A declaration file
   * is dropped whole, so each script import in one is `'type'`.
   * `'asset'` for a non-script target (stylesheet, JSON); core never reads its `file`.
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
 * answers. Every path a member returns is absolute, in the platform's separator. One found through a
 * relative import or an alias keeps its symlinks, and is spelled as on disk (`toDiskCase`): core
 * compares it with the paths of the mappings.
 */
export interface ModuleAnalyzer {
  /**
   * The aliases of the build the analyzer was set up for, `{}` if it has none. With an absolute
   * path, those of that tsconfig, through `extends`: what `fromTsConfig` reads.
   */
  aliases: (tsConfig?: string) => AliasMap;
  /**
   * `null` for a package (bare, and resolves into an installed package or not at all) or an
   * unresolved specifier. A package linked into `node_modules` counts as installed. An alias to a
   * package's own files or its `@types` still means that package; one that gives an installed file
   * another name (`react` to `preact/compat`) answers the file.
   * The answer may be a `.d.ts`; core follows it to the script it describes.
   * `fromFile` need not exist, and a specifier may name the file in full (`./file.ts`).
   */
  resolve: (specifier: string, fromFile: string, scope: ResolveScope) => string | null;
  /**
   * Every specifier of the compiled file, in source order: `import()`, `require()`,
   * `import x = require()`, `/// <reference>` and assets included, and the imports the compiler
   * injects (`jsx-runtime`, `tslib`). `[]` for a missing file. Reads the file again on each call.
   */
  imports: (file: string, scope: ResolveScope) => readonly ImportEdge[];
  /** May keep parsed files across sessions, never ids or surfaces. */
  session: (roots: readonly string[], resolve: Resolve) => AnalysisSession;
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
