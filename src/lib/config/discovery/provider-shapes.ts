// The shapes of the v5 navigator contract, internal until they move to ./domain.

// Pattern -> every target, absolute.
export type AliasMap = Readonly<Record<string, readonly string[]>>;

// `file` is where `specifier` resolves from the importing file; null for a package or an
// unresolved specifier.
export interface ImportEdge {
  specifier: string;
  file: string | null;
}
