// The shapes of the v5 navigator contract, internal until they move to ./domain.

// Pattern -> every target, absolute.
export type AliasMap = Readonly<Record<string, readonly string[]>>;

// `file` is null for a bare specifier and for one that resolves to nothing.
export interface ImportEdge {
  specifier: string;
  file: string | null;
}
