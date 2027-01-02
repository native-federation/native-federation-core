import { types } from 'util';

const isIdentifierName = (name: string): boolean => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);

export interface CjsWrapPlan {
  wrap: boolean;
  keys: string[];
  esModule: boolean;
  hasDefault: boolean;
}

// UMD/CJS packages (e.g. dayjs) assign named exports at runtime, invisible to static lexers.
export const planCjsWrap = (mod: unknown): CjsWrapPlan => {
  const none = { wrap: false, keys: [], esModule: false, hasDefault: false };
  if (mod === null || (typeof mod !== 'object' && typeof mod !== 'function')) return none;
  if (types.isModuleNamespaceObject(mod)) return none;

  const keys = Object.keys(mod as object).filter(
    key => key !== 'default' && key !== '__esModule' && isIdentifierName(key)
  );

  // A module that is its own default is a plain one: marked, a `require` could give its namespace,
  // which can't be called.
  // Read through its descriptor, since a getter may throw in Node.
  const own = Object.getOwnPropertyDescriptor(mod, 'default')?.value;
  const esModule = !!(mod as Record<string, unknown>)['__esModule'] && own !== mod;

  return { wrap: esModule || keys.length > 0, keys, esModule, hasDefault: 'default' in mod };
};

// The `export { local as key }` clause lets reserved-word keys (`class`) pass without escaping.
export const buildSyntheticCjsEntry = (
  importPath: string,
  { keys, esModule, hasDefault }: Omit<CjsWrapPlan, 'wrap'>
): string => {
  const spec = JSON.stringify(importPath);
  // An `__esModule` module's default export is its `default` property. Under node-style
  // interop the namespace's `default` is the whole module instead, so unwrap it once more. Without
  // a `default` in Node, unwrap always: the whole module must not become the default.
  const lines = esModule
    ? [
        `import * as _nfModule from ${spec};`,
        `const _nfDefault = _nfModule.default;`,
        `export default _nfDefault && _nfDefault.__esModule${hasDefault ? ` && 'default' in _nfDefault` : ''} ? _nfDefault.default : _nfDefault;`,
      ]
    : [`import _nfModule from ${spec};`, `export default _nfModule;`];

  keys.forEach((key, i) => lines.push(`const _nf${i} = _nfModule[${JSON.stringify(key)}];`));
  const names = keys.map((key, i) => `_nf${i} as ${key}`);
  if (esModule) {
    lines.push(`const _nfEsModule = true;`);
    names.push(`_nfEsModule as __esModule`);
  }
  if (names.length > 0) lines.push(`export { ${names.join(', ')} };`);

  return lines.join('\n') + '\n';
};

/**
 * The source of a function that takes the namespace of a shared package and returns what `require()`
 * of it gives. Paste it into the bundle; its limit is in docs/contract.md.
 */
export const toRequireResultSource: string = `function (namespace) {
  // Node's own name for the module.exports of a CommonJS file it loads itself.
  if ('module.exports' in namespace) return namespace['module.exports'];
  if (namespace.__esModule || !('default' in namespace)) return namespace;
  var names = Object.keys(namespace);
  var keys = Object.keys(Object(namespace.default));
  var isKey = function (name) { return name !== 'default' && keys.indexOf(name) >= 0; };
  // By name, not by value: a package may change a property after it loaded, or lack one it has in Node.
  // That one is undefined, but so is an export an ES module assigns later: another name has to match.
  var isCommonJs = names.length === 1 || names.some(isKey) && names.every(function (name) {
    return name === 'default' || isKey(name) || namespace[name] === undefined;
  });
  if (isCommonJs) return namespace.default;
  // Getters, since an ES module can change an export after it loaded.
  return names.reduce(function (result, name) {
    var get = function () { return namespace[name]; };
    return Object.defineProperty(result, name, { enumerable: true, get: get });
  }, { __esModule: true });
}`;

export const isEsmInteropError = (err: unknown): boolean => {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'ERR_REQUIRE_ESM' || code === 'ERR_REQUIRE_ASYNC_MODULE') return true;
  return (
    err instanceof SyntaxError &&
    /Unexpected token 'export'|Cannot use import statement|export|import statement/.test(
      err.message
    )
  );
};
