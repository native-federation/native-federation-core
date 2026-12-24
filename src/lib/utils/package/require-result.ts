/**
 * What `require()` of a shared package returns, given the package's ES namespace. Uses nothing
 * outside its body, so an adapter can put its source in the code it generates.
 * Wrong for an ES module with only a default, or whose default object has all its export names:
 * taken for CommonJS. Keys of an `__esModule` package that are no valid names are lost.
 */
export function toRequireResult(namespace: Record<string, unknown>): unknown {
  if (namespace['__esModule']) return namespace;
  const hasDefault = 'default' in namespace;
  const names = new Set(Object.keys(Object(namespace['default'])));
  // By name, not by value: a CommonJS package may change a property after it loaded.
  const isCommonJs =
    hasDefault &&
    Object.keys(namespace).every(
      key => key === 'default' || names.has(key) || namespace[key] === undefined
    );
  return isCommonJs
    ? namespace['default']
    : Object.assign(hasDefault ? { __esModule: true } : {}, namespace);
}
