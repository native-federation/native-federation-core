/**
 * What `require()` of a shared package returns, given the package's ES namespace. Uses nothing
 * outside its body, so an adapter can put its source in the code it generates.
 * Wrong for an ES module with only a default: taken for a CommonJS package, so
 * `require('x').default` misses. Keys of an `__esModule` package that are no valid names are lost.
 */
export function toRequireResult(namespace: Record<string, unknown>): unknown {
  if (namespace['__esModule']) return namespace;
  const exported = namespace['default'] as Record<string, unknown> | null | undefined;
  const hasDefault = 'default' in namespace;
  const isCommonJs =
    hasDefault &&
    Object.keys(namespace).every(
      key =>
        key === 'default' ||
        (exported !== null && exported !== undefined && exported[key] === namespace[key])
    );
  return isCommonJs ? exported : Object.assign(hasDefault ? { __esModule: true } : {}, namespace);
}
