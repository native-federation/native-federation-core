import { describe, expect, it } from 'vitest';
import { declareSharedMappings } from './declared-mappings.js';
import type { SharedMappingEntry } from '../domain/config/federation-config.contract.js';

describe('declareSharedMappings', () => {
  // Only an absent sharedMappings selects every alias; an empty list selects none.
  it('returns the declared patterns, or null when none are declared', () => {
    const selection: SharedMappingEntry[] = ['@a', [['@b/*'], { singleton: false }]];
    expect(declareSharedMappings(selection).selection.patterns).toEqual(['@a', '@b/*']);
    expect(declareSharedMappings([]).selection.patterns).toEqual([]);
    expect(declareSharedMappings().selection.patterns).toBeNull();
  });

  it('accepts a repeated declaration with the same config', () => {
    const entries = [
      { package: '@a/x', pool: 'a' },
      { package: '@a/x', pool: 'a' },
    ];
    expect(declareSharedMappings(entries).packages).toEqual({
      '@a/x': { pool: 'a' },
    });
  });

  it('rejects a repeated declaration with another config', () => {
    const entries = [
      { package: '@a/x', pool: 'a' },
      { package: '@a/x', pool: 'b' },
    ];
    expect(() => declareSharedMappings(entries)).toThrow(
      `Shared mapping package '@a/x' is declared twice with different configs (pool: "a" vs "b").`
    );
  });

  // Untyped configs can hand over anything.
  it.each([[{}], [{ package: 1 }], [null]])('rejects the malformed entry %j', entry => {
    const entries = [entry] as unknown as SharedMappingEntry[];
    expect(() => declareSharedMappings(entries)).toThrow(
      `Invalid sharedMappings entry ${JSON.stringify(entry)}`
    );
  });

  it('rejects a build on a declaration', () => {
    const entries = [{ package: '@a/x', build: 'separate' }] as unknown as SharedMappingEntry[];
    expect(() => declareSharedMappings(entries)).toThrow(
      "Shared mapping package '@a/x' sets build"
    );
  });

  it('spreads one config across every key of its tuple', () => {
    const result = declareSharedMappings([[['@org/a', '@org/b'], { requiredVersion: '^1.0.0' }]]);

    expect(result.configs).toEqual({
      '@org/a': { requiredVersion: '^1.0.0' },
      '@org/b': { requiredVersion: '^1.0.0' },
    });
  });

  // First-match-wins is the resolution rule downstream; declaration order has to survive here.
  it('keeps the first config declared for a repeated pattern', () => {
    const result = declareSharedMappings([
      [['@org/a'], { singleton: true }],
      [['@org/a'], { singleton: false }],
    ]);

    expect(result.configs).toEqual({ '@org/a': { singleton: true } });
  });

  // `mappingsFromWorkspace().get()` emits bare strings on purpose, so a bare pattern ahead of a
  // config never shadows it: `@org/ui` keeps `singleton: false` under first-match-wins.
  it('stores no config for a bare pattern', () => {
    const result = declareSharedMappings(['@org/*', [['@org/ui'], { singleton: false }]]);

    expect(result.configs).toEqual({ '@org/ui': { singleton: false } });
  });
});
