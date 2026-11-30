/** Pattern -> every target, absolute, in the platform's separator. */
export type AliasMap = Readonly<Record<string, readonly string[]>>;

export interface ResolveScope {
  aliases: AliasMap;
}

export type Resolve = (specifier: string, fromFile: string) => string | null;

export interface ImportEdge {
  specifier: string;
  /** Always `navigator.resolve(specifier, importer, scope)`. */
  file: string | null;
  /** `'type'` only when the compiled file drops the import; unsure is `'value'`. */
  kind: 'value' | 'type' | 'asset';
}

export interface ProviderContext {
  workspaceRoot: string;
  aliasSource: string | null;
  /** Absolute path of the tsconfig the build compiles with. */
  tsConfig: string | null;
}

export interface ModuleNavigator {
  aliases(): AliasMap;
  /** `null` for a package (bare, no alias matches) or an unresolved specifier. */
  resolve(specifier: string, fromFile: string, scope: ResolveScope): string | null;
  imports(file: string, scope: ResolveScope): readonly ImportEdge[];
}

/** Equal ids are the same binding; never compared across sessions. */
export type BindingId = string;

export interface ModuleAnalysis {
  session(roots: readonly string[], resolve: Resolve): AnalysisSession;
}

export interface AnalysisSession {
  /**
   * Value exports by name; `null` declines, an empty map means none. With `complete`, every value
   * export is listed or the answer is `null`.
   */
  exports(file: string, options: { complete: boolean }): ReadonlyMap<string, BindingId> | null;
}
