import { describe, expect, it } from 'vitest';
import {
  isIdentifierName,
  planCjsWrap,
  buildSyntheticCjsEntry,
  isEsmInteropError,
} from './cjs-named-exports.js';
import { toRequireResult } from './require-result.js';

// Runs a synthetic entry with its one import bound to `namespace` and returns its exports.
const evaluateEntry = (code: string, namespace: object): Record<string, unknown> => {
  const body = code
    .replace(/^import \* as _nfModule from .*$/m, 'const _nfModule = namespace;')
    .replace(/^import _nfModule from .*$/m, 'const _nfModule = namespace.default;')
    .replace(/^export default (.*);$/m, 'exports.default = $1;')
    .replace(/^export \{ (.*) \};$/m, (_, list: string) =>
      list
        .split(', ')
        .map(pair => pair.split(' as '))
        .map(([local, name]) => `exports[${JSON.stringify(name)}] = ${local};`)
        .join('\n')
    );
  const exports: Record<string, unknown> = {};
  new Function('namespace', 'exports', body)(namespace, exports);
  return exports;
};

// The shape of @babel/runtime's CommonJS helpers.
const ownDefault = (names: object) => {
  const fn = () => 'called';
  return Object.assign(fn, { __esModule: true, default: fn }, names);
};

describe('isIdentifierName', () => {
  it('accepts valid identifiers and rejects the rest', () => {
    for (const ok of ['isDayjs', '_x', '$', 'a1']) expect(isIdentifierName(ok)).toBe(true);
    for (const bad of ['1a', 'a-b', 'a.b', '', 'a b']) expect(isIdentifierName(bad)).toBe(false);
  });
});

describe('planCjsWrap', () => {
  it('wraps a CJS object, dropping default/__esModule and non-identifier keys', () => {
    const plan = planCjsWrap({ isDayjs: () => {}, extend: () => {}, default: 1, '0bad': 1 });
    expect(plan.wrap).toBe(true);
    expect(plan.keys.sort()).toEqual(['extend', 'isDayjs']);
  });

  it('does not wrap ES-module namespaces', async () => {
    const code = 'export const foo = 1;';
    const namespace = await import(/* @vite-ignore */ `data:text/javascript,${code}`);

    expect(planCjsWrap(namespace).wrap).toBe(false);
  });

  // rxjs's dist/cjs: a CommonJS build compiled from ES modules.
  it('wraps an __esModule object, marking it', () => {
    expect(planCjsWrap({ __esModule: true, Observable: class {}, default: 1 })).toEqual({
      wrap: true,
      keys: ['Observable'],
      esModule: true,
      hasDefault: true,
    });
  });

  it('wraps an __esModule object that has only a default', () => {
    expect(planCjsWrap({ __esModule: true, default: 1 })).toEqual({
      wrap: true,
      keys: [],
      esModule: true,
      hasDefault: true,
    });
  });

  it('keeps the names of a module whose default getter throws', () => {
    const cjs = Object.defineProperty({ __esModule: true, named: 1 }, 'default', {
      enumerable: true,
      get: () => {
        throw new ReferenceError('window is not defined');
      },
    });
    expect(planCjsWrap(cjs)).toEqual({
      wrap: true,
      keys: ['named'],
      esModule: true,
      hasDefault: true,
    });
  });

  it.each([
    ['without other properties', {}, { wrap: false, keys: [] }],
    ['with a named one', { named: 1 }, { wrap: true, keys: ['named'] }],
  ])('treats an __esModule function that is its own default as plain: %s', (_, names, plan) => {
    expect(planCjsWrap(ownDefault(names))).toEqual({ ...plan, esModule: false, hasDefault: true });
  });

  it('does not wrap primitives, null, or objects with no extra keys', () => {
    expect(planCjsWrap(null).wrap).toBe(false);
    expect(planCjsWrap(42).wrap).toBe(false);
    expect(planCjsWrap({ default: 1 }).wrap).toBe(false);
  });
});

describe('buildSyntheticCjsEntry', () => {
  it('re-exports default plus each name via an alias clause', () => {
    const out = buildSyntheticCjsEntry('/n/dayjs/dayjs.min.js', {
      keys: ['isDayjs', 'extend'],
      esModule: false,
      hasDefault: false,
    });
    expect(out).toContain(`import _nfModule from "/n/dayjs/dayjs.min.js";`);
    expect(out).toContain(`export default _nfModule;`);
    expect(out).toContain(`const _nf0 = _nfModule["isDayjs"];`);
    expect(out).toContain(`export { _nf0 as isDayjs, _nf1 as extend };`);
    expect(out).not.toContain('__esModule');
  });

  it('reads the names of an __esModule module through its namespace', () => {
    const out = buildSyntheticCjsEntry('/n/rxjs/dist/cjs/index.js', {
      keys: ['Observable'],
      esModule: true,
      hasDefault: true,
    });
    expect(out).toContain(`import * as _nfModule from "/n/rxjs/dist/cjs/index.js";`);
    expect(out).toContain(`const _nf0 = _nfModule["Observable"];`);
    expect(out).toContain(`export { _nf0 as Observable, _nfEsModule as __esModule };`);
  });

  // The namespace a bundler hands the entry for a CommonJS module differs by interop mode:
  // `default` is either `exports.default` or the whole `module.exports`. Both must yield the
  // module's own default.
  it.each<[string, { default?: unknown; named?: string }]>([
    ['a default and a name', { default: () => 'default', named: 'named' }],
    ['only a default', { default: () => 'default' }],
    ['a default that is an __esModule object', { default: { __esModule: true, a: 1 } }],
    ['such a default and a name', { default: { __esModule: true, a: 1 }, named: 'named' }],
    ['a name but no default', { named: 'named' }],
    ['no exports', {}],
  ])('publishes an __esModule module the same in either interop mode: %s', (_, own) => {
    const cjs = { __esModule: true, ...own };
    const out = buildSyntheticCjsEntry('/n/x/index.js', planCjsWrap(cjs));

    for (const namespace of [{ ...cjs }, { ...cjs, default: cjs }]) {
      const exports = evaluateEntry(out, namespace);
      expect(exports).toStrictEqual({ default: undefined, ...cjs });
      expect(exports['default']).toBe(own.default);
    }
  });

  // Some CommonJS packages put the tag of an ES module namespace on their exports.
  it.each([{}, { named: 1 }])('publishes the default of a package tagged as a module', names => {
    const cjs = { [Symbol.toStringTag]: 'Module', __esModule: true, default: 'D', ...names };
    const plan = planCjsWrap(cjs);
    expect(plan.wrap).toBe(true);

    const out = buildSyntheticCjsEntry('/n/x/index.js', plan);
    for (const namespace of [{ ...cjs }, { ...cjs, default: cjs }]) {
      expect(evaluateEntry(out, namespace)).toMatchObject({ default: 'D', ...names });
    }
  });

  it.each([{}, { named: 1 }])(
    'lets a require give back a function that is its own default',
    names => {
      const fn = ownDefault(names);
      const out = buildSyntheticCjsEntry('/n/x/index.js', planCjsWrap(fn));

      for (const namespace of [{ ...fn }, { ...fn, default: fn }]) {
        expect(toRequireResult(evaluateEntry(out, namespace))).toBe(fn);
      }
    }
  );

  it('publishes a default that exists only in the browser', () => {
    const out = buildSyntheticCjsEntry('/n/x/index.js', planCjsWrap({ __esModule: true, a: 1 }));
    const cjs = { __esModule: true, a: 1, default: 'D' };
    for (const namespace of [cjs, { ...cjs, default: cjs }]) {
      expect(evaluateEntry(out, namespace)['default']).toBe('D');
    }
  });

  it('emits default-only when there are no names', () => {
    const out = buildSyntheticCjsEntry('/n/x/index.js', planCjsWrap({}));
    expect(out).toContain('export default _nfModule;');
    expect(out).not.toContain('export {');
  });
});

describe('isEsmInteropError', () => {
  it('recognises ESM require errors', () => {
    expect(isEsmInteropError({ code: 'ERR_REQUIRE_ESM' })).toBe(true);
    expect(isEsmInteropError({ code: 'ERR_REQUIRE_ASYNC_MODULE' })).toBe(true);
    expect(isEsmInteropError(new SyntaxError("Unexpected token 'export'"))).toBe(true);
  });

  it('does not treat genuine failures as ESM interop', () => {
    expect(isEsmInteropError(new ReferenceError('window is not defined'))).toBe(false);
    expect(isEsmInteropError({ code: 'ERR_MODULE_NOT_FOUND' })).toBe(false);
  });
});
