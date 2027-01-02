import { describe, expect, it } from 'vitest';
import {
  planCjsWrap,
  buildSyntheticCjsEntry,
  isEsmInteropError,
  toRequireResultSource,
} from './cjs-named-exports.js';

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

describe('planCjsWrap', () => {
  it('wraps a CJS object, dropping default/__esModule and non-identifier keys', () => {
    const names = ['isDayjs', '_x', '$', 'a1'];
    const other = ['default', '1a', 'a-b', 'a.b', '', 'a b'];
    const plan = planCjsWrap(Object.fromEntries([...names, ...other].map(key => [key, 1])));
    expect(plan.wrap).toBe(true);
    expect(plan.keys.sort()).toEqual(names.sort());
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

  it.each([{}, { named: 1 }])('keeps a function that is its own default as the default', names => {
    const fn = ownDefault(names);
    const out = buildSyntheticCjsEntry('/n/x/index.js', planCjsWrap(fn));

    for (const namespace of [{ ...fn }, { ...fn, default: fn }]) {
      const exports = evaluateEntry(out, namespace);
      expect(exports['default']).toBe(fn);
      expect(exports).not.toHaveProperty('__esModule');
    }
  });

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

describe('toRequireResultSource', () => {
  const toRequireResult = new Function(`return (${toRequireResultSource});`)() as (
    namespace: object
  ) => unknown;

  // What a bundle that requires the package sees of the entry core writes for it, in each interop mode.
  const published = (cjs: unknown): object[] => {
    const entry = buildSyntheticCjsEntry('/n/x/index.js', planCjsWrap(cjs));
    const own = { ...Object(cjs) };
    return [{ ...own, default: cjs }, ...(own.__esModule ? [own] : [])].map(namespace =>
      Object.assign(Object.create(null), evaluateEntry(entry, namespace))
    );
  };

  class Emitter {
    on() {
      return 'on';
    }
  }

  it.each<[string, unknown]>([
    ['a function', () => 'called'],
    ['a function with properties', Object.assign(() => 'called', { version: '1' })],
    ['a class with a static', Object.assign(class {}, { Op: 'op' })],
    ['a function that is its own default', ownDefault({})],
    ['a function that is its own default, with a name', ownDefault({ Op: 'op' })],
    ['an object', { a: 1, b: undefined }],
    ['an object with a key that is no name', { a: 1, 'b-c': 2 }],
    ['an object with a default', { a: 1, default: 'D' }],
    ['an empty object', {}],
    ['an instance with only inherited methods', new Emitter()],
    ['an instance with a property of its own', Object.assign(new Emitter(), { a: 1 })],
    ['a string', 'text'],
    ['a falsy primitive', 0],
    ['null', null],
  ])('gives the module.exports of a CommonJS package that exports %s', (_, cjs) => {
    for (const namespace of published(cjs)) expect(toRequireResult(namespace)).toBe(cjs);
  });

  it.each<[string, { default?: unknown; named?: string }]>([
    ['a default and a name', { default: () => 'default', named: 'named' }],
    ['only a default', { default: () => 'default' }],
    ['a primitive default', { default: 'text' }],
    ['a default that holds its names', { default: { named: 'named' }, named: 'named' }],
    ['a default that is an __esModule object', { default: { __esModule: true, a: 1 } }],
    ['a name but no default', { named: 'named' }],
  ])('gives the exports of a compiled ES module with %s', (_, own) => {
    const cjs = { __esModule: true, ...own };
    for (const namespace of published(cjs)) {
      const result = { ...Object(toRequireResult(namespace)) };
      expect(result).toStrictEqual({ default: undefined, ...cjs });
      expect(result.default).toBe(own.default);
    }
  });

  it('gives the module.exports of a package that changed after it loaded', () => {
    const cjs: Record<string, unknown> = { state: 'initial' };
    const [namespace] = published(cjs);
    cjs['state'] = 'changed';
    expect(toRequireResult(namespace!)).toBe(cjs);
  });

  it('gives the module.exports of a package that lacks a name it had in Node', () => {
    const entry = buildSyntheticCjsEntry('/n/x/index.js', planCjsWrap({ a: 1, act: 2 }));
    const cjs = { a: 1 };
    expect(toRequireResult(evaluateEntry(entry, { default: cjs }))).toBe(cjs);
  });

  // The namespace of a CommonJS file that Node loads itself.
  it('takes the name Node gives to module.exports', () => {
    expect(toRequireResult({ default: 'D', a: 1, 'module.exports': 'exports' })).toBe('exports');
  });

  it('marks an ES module with a default, and keeps its exports live', () => {
    const fn = () => 'called';
    const namespace = { default: fn, count: 0 };
    const result = toRequireResult(namespace);
    namespace.count++;
    expect(result).toEqual({ __esModule: true, default: fn, count: 1 });
  });

  // Core lists a package's own keys only, so an inherited one tells it from a CommonJS package.
  it('marks an ES module whose names are inherited by its default', () => {
    const emitter = new Emitter();
    const result = toRequireResult({ default: emitter, on: emitter.on });
    expect(result).toEqual({ __esModule: true, default: emitter, on: emitter.on });
  });

  // An undefined name alone does not make it a CommonJS package.
  it.each<[string, unknown]>([
    ['a function', () => 'called'],
    ['an object', { init: () => 'called' }],
  ])('keeps an export that an ES module assigns later, with %s as its default', (_, value) => {
    const namespace: Record<string, unknown> = { default: value, app: undefined };
    const result = toRequireResult(namespace);
    namespace['app'] = 'ready';
    expect(result).toEqual({ __esModule: true, default: value, app: 'ready' });
  });

  it('returns an ES module without a default as it is', () => {
    const namespace = { a: 1 };
    expect(toRequireResult(namespace)).toBe(namespace);
  });

  // The limit in docs/contract.md.
  it.each<[string, { default: unknown; a?: number }]>([
    ['only a default', { default: 'text' }],
    ['a default that has its other exports', { default: { a: 1 }, a: 1 }],
  ])('takes an ES module with %s for a CommonJS package', (_, namespace) => {
    expect(toRequireResult(namespace)).toBe(namespace.default);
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
