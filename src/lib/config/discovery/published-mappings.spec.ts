import { describe, expect, it } from 'vitest';
import { publishedMappings } from './published-mappings.js';
import { mappingEntryOf } from '../select-mappings.js';
import type { MappingPackageConfig } from '../../domain/config/federation-config.contract.js';

const publish = (
  packages: Record<string, MappingPackageConfig>,
  reached: string[],
  listed: string[] = []
) =>
  Object.keys(
    publishedMappings(
      Object.fromEntries(reached.map(s => [s, `/ws/${s}.ts`])),
      Object.fromEntries(listed.map(s => [s, `/ws/${s}.ts`])),
      mappingEntryOf(packages)
    )
  );

const GROUP = { entries: { '@org/ui': 'libs/ui/index.ts', '@org/ui/*': 'libs/ui/*/index.ts' } };
const STAR = { entries: { '@org/ui/*': 'libs/ui/*/index.ts' } };

describe('publishedMappings', () => {
  it('publishes what is reached and prunes what is only listed', () => {
    expect(publish({ '@org/ui': GROUP }, ['@org/ui/a'], ['@org/ui', '@org/ui/b'])).toEqual([
      '@org/ui/a',
    ]);
  });

  it('publishes every listed entry of a group once one is reached, with prune: false', () => {
    const pkg = { ...GROUP, secondaries: { prune: false } };

    expect(publish({ '@org/ui': pkg }, ['@org/ui/a'], ['@org/ui', '@org/ui/b'])).toEqual([
      '@org/ui',
      '@org/ui/b',
      '@org/ui/a',
    ]);
    expect(publish({ '@org/ui': pkg }, [], ['@org/ui', '@org/ui/b'])).toEqual([]);
  });

  // Each match of a * packages key is a package reached only by itself.
  it('widens nothing with prune: false on a * package', () => {
    const pkg = { ...STAR, secondaries: { prune: false } };

    expect(publish({ '@org/ui/*': pkg }, ['@org/ui/a'], ['@org/ui/b'])).toEqual(['@org/ui/a']);
  });

  it('publishes an included entry unreached, a pattern include as a filter', () => {
    const pkg = { ...STAR, secondaries: { include: ['@org/ui/b*'] } };

    expect(publish({ '@org/ui/*': pkg }, [], ['@org/ui/a', '@org/ui/b', '@org/ui/bb'])).toEqual([
      '@org/ui/b',
      '@org/ui/bb',
    ]);
  });

  it('lets exclude win over include and the walk', () => {
    const pkg = { ...STAR, secondaries: { include: ['@org/ui/*'], exclude: ['@org/ui/a'] } };

    expect(publish({ '@org/ui/*': pkg }, ['@org/ui/a'], ['@org/ui/b'])).toEqual(['@org/ui/b']);
  });

  it("reads each specifier's own package", () => {
    const packages = {
      '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts' } },
      '@org/data': {
        entries: { '@org/data': 'libs/data/index.ts' },
        secondaries: { include: ['@org/data'] },
      },
    };

    expect(publish(packages, [], ['@org/ui', '@org/data'])).toEqual(['@org/data']);
  });
});
