/**
 * What `require()` of a shared package returns, given its ES namespace. Uses nothing outside its
 * body, so its source can go in generated code. An ES module with only a default, whose default
 * has all its export names, or whose other exports are still undefined, is taken for CommonJS. Any
 * other with a default is a copy that misses later changes, as is a CommonJS package that deleted a
 * property after it loaded. An `__esModule` package is its namespace: read-only, `__esModule`
 * enumerable, without the keys that are no valid names.
 */
export function toRequireResult(namespace: Record<string, unknown>): unknown {
  if (namespace['__esModule'] || !('default' in namespace)) return namespace;
  const names = new Set(Object.keys(Object(namespace['default'])));
  // By name, not by value: a CommonJS package may change a property after it loaded.
  const isCommonJs = Object.keys(namespace).every(
    key => key === 'default' || names.has(key) || namespace[key] === undefined
  );
  return isCommonJs ? namespace['default'] : Object.assign({ __esModule: true }, namespace);
}
