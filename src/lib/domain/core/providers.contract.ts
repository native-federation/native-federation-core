/** Pattern -> every target, absolute, in the platform's separator. */
export type AliasMap = Readonly<Record<string, readonly string[]>>;

/** A provider may cache resolutions for the lifetime of one `ResolveScope` object. */
export interface ResolveScope {
  aliases: AliasMap;
}

/** Core's resolve with the scope already bound; analysis resolves only through it. */
export type Resolve = (specifier: string, fromFile: string) => string | null;

export interface ImportEdge {
  specifier: string;
  /** Always `resolve(specifier, <the file passed to imports()>, scope)`; platform separator. */
  file: string | null;
  /**
   * `'type'` only when the compiled file drops the import; unsure is `'value'`.
   * `'asset'` for a non-script target (stylesheet, JSON); core never reads its `file`.
   * A specifier imported as both type and value gives one edge per kind.
   */
  kind: 'value' | 'type' | 'asset';
}

export interface ProviderOptions {
  workspaceRoot: string;
  /**
   * Absolute path of the file `aliases()` reads and, without a `tsConfig`, bare imports resolve
   * through; `null` means no aliases.
   */
  aliasSource: string | null;
  /**
   * Absolute path of the tsconfig the build compiles with; `null` means no compile facts (no
   * injected imports).
   */
  tsConfig: string | null;
  /** The config's `platform`: the conditions a package.json `exports` is read with, default `'browser'`. */
  platform?: 'browser' | 'node';
}

// Members are properties, not methods, so implementers' parameters are checked strictly.

/** Members never throw; a factory rejects instead. */
export interface ModuleNavigator {
  aliases: () => AliasMap;
  /**
   * `null` for a package (bare, and resolves into an installed package or not at all) or an
   * unresolved specifier. A package linked into `node_modules` counts as installed, unless an alias
   * names it.
   * `fromFile` need not exist.
   */
  resolve: (specifier: string, fromFile: string, scope: ResolveScope) => string | null;
  /**
   * Every specifier of the compiled file, in source order: `import()`, `require()`,
   * `import x = require()`, `/// <reference>` and assets included, and the imports the compiler
   * injects (`jsx-runtime`, `tslib`).
   * An edge never names a `.d.ts` when a script sits beside it or its package.json exports one
   * for it.
   */
  imports: (file: string, scope: ResolveScope) => readonly ImportEdge[];
}

/**
 * Equal ids are the same binding; never compared across sessions.
 * Every unresolved import is its own binding.
 */
export type BindingId = string;

/** Never throws. May keep parsed files across sessions, never ids or surfaces. */
export interface ModuleAnalysis {
  session: (roots: readonly string[], resolve: Resolve) => AnalysisSession;
}

/** Never throws; it answers from a sync bundler hook. */
export interface AnalysisSession {
  /**
   * Value exports by name; `null` declines, an empty map means none.
   * With `complete`, every value export is listed or the answer is `null`, so an `export *` that
   * `resolve` cannot follow makes it `null`.
   */
  exports: (file: string, options: { complete: boolean }) => ReadonlyMap<string, BindingId> | null;
}
