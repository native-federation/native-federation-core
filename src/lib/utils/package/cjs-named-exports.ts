/** A key is re-exportable only if it is a syntactically valid identifier name. */
export const isIdentifierName = (name: string): boolean => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);

export interface CjsWrapPlan {
  wrap: boolean;
  keys: string[];
  esModule: boolean;
}

/**
 * Decides whether a `require()`d CommonJS value needs a synthetic named-export
 * wrapper, and which names to re-export. UMD/CJS packages (e.g. dayjs) assign
 * named exports dynamically, invisible to static lexers; enumerating the value
 * recovers them. ES-module namespaces are skipped.
 */
export const planCjsWrap = (mod: unknown): CjsWrapPlan => {
  const none = { wrap: false, keys: [], esModule: false };
  if (mod === null || (typeof mod !== 'object' && typeof mod !== 'function')) return none;
  if ((mod as Record<PropertyKey, unknown>)[Symbol.toStringTag] === 'Module') return none;

  const keys = Object.keys(mod as object).filter(
    key => key !== 'default' && key !== '__esModule' && isIdentifierName(key)
  );

  return {
    wrap: keys.length > 0,
    keys,
    esModule: !!(mod as Record<string, unknown>)['__esModule'],
  };
};

/**
 * Synthetic ESM entry re-exporting the CommonJS default plus each discovered name.
 * The `export { local as key }` clause lets reserved-word keys (`class`, `default`)
 * pass without escaping.
 */
export const buildSyntheticCjsEntry = (
  importPath: string,
  { keys, esModule }: Pick<CjsWrapPlan, 'keys' | 'esModule'>
): string => {
  const spec = JSON.stringify(importPath);
  // An `__esModule` module's default export is its `default` property. Under node-style
  // interop the namespace's `default` is the whole module instead, so unwrap it once more.
  const lines = esModule
    ? [
        `import * as _nfModule from ${spec};`,
        `const _nfDefault = _nfModule.default;`,
        `export default _nfDefault && _nfDefault.__esModule ? _nfDefault.default : _nfDefault;`,
      ]
    : [`import _nfModule from ${spec};`, `export default _nfModule;`];

  if (keys.length > 0) {
    keys.forEach((key, i) => lines.push(`const _nf${i} = _nfModule[${JSON.stringify(key)}];`));
    lines.push(`export { ${keys.map((key, i) => `_nf${i} as ${key}`).join(', ')} };`);
  }

  return lines.join('\n') + '\n';
};

/** True when a `require()` failure just means the file was ESM after all. */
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
