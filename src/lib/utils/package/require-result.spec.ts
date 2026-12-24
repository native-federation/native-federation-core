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

  it('gives the names of an ES module without a default', () => {
    const result = toResult({ a: 1 });

    expect(result).toEqual({ a: 1 });
    expect(importDefault(result).default).toBe(result);
  });
});
