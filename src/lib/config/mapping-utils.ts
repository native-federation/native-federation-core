// TypeScript's `paths` precedence between two keys that match one specifier: an exact key, else
// the longest prefix before '*', else the key listed first. See docs/architecture/shared-mappings.md.
export function keyPrecedence(
  keyOrder: readonly string[]
): (key: string, other: string) => boolean {
  const position = new Map(keyOrder.map((key, i) => [key, i]));
  const prefix = (key: string) => (key.includes('*') ? key.indexOf('*') : Infinity);
  return (key, other) =>
    prefix(key) !== prefix(other)
      ? prefix(key) > prefix(other)
      : (position.get(key) ?? Infinity) < (position.get(other) ?? Infinity);
}
