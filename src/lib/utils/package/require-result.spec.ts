import { describe, expect, it } from 'vitest';
import { toRequireResult } from './require-result.js';

// What TypeScript emits around the `require` of a default import.
const importDefault = (m: unknown): { default?: unknown } =>
  (m as { __esModule?: boolean } | null)?.__esModule ? (m as object) : { default: m };

describe.each([
  ['toRequireResult', toRequireResult],
  ['its own source', new Function(`return ${toRequireResult}`)() as typeof toRequireResult],
])('%s', (_, toResult) => {
  const fn = () => 'called';

  it.each<[string, unknown, string[]]>([
    ['an object', { a: 1, b: fn }, ['a', 'b']],
    ['an object with a key that is no valid name', { a: 1, 'a-b': 2 }, ['a']],
    ['an object with a key called default', { default: fn, a: 1 }, ['a']],
    ['a function with properties', Object.assign(() => 1, { a: 1 }), ['a']],
    ['a function', fn, []],
    ['a string', 'text', []],
    ['null', null, []],
  ])('gives back the module.exports of a CommonJS package: %s', (_, exported, names) => {
    const values = exported as Record<string, unknown>;
    const named = Object.fromEntries(names.map(name => [name, values[name]]));
    const result = toResult({ default: exported, ...named });

    expect(result).toBe(exported);
    expect(importDefault(result).default).toBe(exported);
  });

  it('gives back a function whose property was reassigned after it loaded', () => {
    const exported = Object.assign(() => 1, { a: 1 });
    const namespace = { default: exported, a: exported.a };
    exported.a = 2;

    expect(toResult(namespace)).toBe(exported);
  });

  it('gives back an object that lost a property after it loaded', () => {
    const exported = { a: 1 };

    expect(toResult({ default: exported, gone: undefined })).toBe(exported);
  });

  it('keeps the default and names of a package that sets __esModule', () => {
    const result = toResult({ __esModule: true, default: fn, named: 1 });

    expect(result).toMatchObject({ __esModule: true, default: fn, named: 1 });
    expect(importDefault(result).default).toBe(fn);
  });

  it('keeps the names of a package that sets __esModule without a default', () => {
    const result = toResult({ __esModule: true, default: undefined, named: 1 });

    expect(result).toMatchObject({ __esModule: true, named: 1 });
    expect(importDefault(result).default).toBeUndefined();
  });

  it('marks an ES module with a default, so that its default is found', () => {
    const result = toResult({ default: fn, other: 1 });

    expect(result).toEqual({ __esModule: true, default: fn, other: 1 });
    expect(importDefault(result).default).toBe(fn);
  });

  // `name` is also a property of every function, but not one that core publishes.
  it('keeps the export `name` of an ES module that has a function as default', () => {
    expect(toResult({ default: fn, name: 'x' })).toEqual({
      __esModule: true,
      default: fn,
      name: 'x',
    });
  });

  it('reads the namespace of a real ES module', async () => {
    const code = 'export default function f() {} export const other = 1;';
    const namespace = await import(/* @vite-ignore */ `data:text/javascript,${code}`);

    expect(toResult(namespace)).toEqual({ __esModule: true, default: namespace.default, other: 1 });
  });

  it('gives back the namespace itself of an ES module without a default', () => {
    const namespace = { a: 1 };
    const result = toResult(namespace);

    expect(result).toBe(namespace);
    expect(importDefault(result).default).toBe(result);
  });
});
