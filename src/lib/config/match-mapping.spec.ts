import { describe, expect, it } from 'vitest';
import {
  compileMappings,
  isModuleFile,
  isSharedCompiled,
  isSharedMapping,
  matchMapping,
  namesOf,
} from './match-mapping.js';

describe('isModuleFile', () => {
  it.each(['a.ts', 'a.css.ts', 'a.d.b.mts', 'a.d.b.cts'])('takes %s for a script', file => {
    expect(isModuleFile(file)).toBe(true);
  });

  it.each(['a.d.ts', 'a.d.mts', 'a.d.cts', 'a.d.css.ts', 'a.css'])('not %s', file => {
    expect(isModuleFile(file)).toBe(false);
  });
});

describe('isSharedMapping', () => {
  it('matches a wildcard mapping by prefix', () => {
    expect(isSharedMapping('/ws/libs/ui/button.ts', { '/ws/libs/ui/*': '@org/ui/*' })).toBe(true);
    expect(isSharedMapping('/ws/libs/data/x.ts', { '/ws/libs/ui/*': '@org/ui/*' })).toBe(false);
  });

  it('matches an exact (non-wildcard) mapping or a file under it', () => {
    const mapping = { '/ws/libs/ui': '@org/ui' };
    expect(isSharedMapping('/ws/libs/ui', mapping)).toBe(true);
    expect(isSharedMapping('/ws/libs/ui/button.ts', mapping)).toBe(true);
    expect(isSharedMapping('/ws/libs/uikit', mapping)).toBe(false);
  });
});

describe('matchMapping', () => {
  it('captures the wildcard segment and strips the extension', () => {
    expect(matchMapping('/ws/libs/ui/button.ts', { '/ws/libs/ui/*': '@org/ui/*' })).toBe(
      '@org/ui/button'
    );
  });

  it('captures using the first suffix occurrence after the prefix', () => {
    expect(matchMapping('/ws/libs/ui/index.ts', { '/ws/libs/*/index.ts': '@org/*' })).toBe(
      '@org/ui'
    );
  });

  it('resolves a barrel (index) file to its directory mapping', () => {
    expect(matchMapping('/ws/libs/ui/index.ts', { '/ws/libs/ui': '@org/ui' })).toBe('@org/ui');
  });

  it('returns null when nothing matches', () => {
    expect(matchMapping('/ws/other/x.ts', { '/ws/libs/ui/*': '@org/ui/*' })).toBeNull();
  });
});

describe('compileMappings', () => {
  it('serves every lookup from one compiled table', () => {
    const compiled = compileMappings({
      '/ws/libs/ui/*': '@org/ui/*',
      '/ws/libs/data': '@org/data',
    });

    expect(namesOf('/ws/libs/ui/button.ts', compiled)).toEqual(['@org/ui/button']);
    expect(namesOf('/ws/libs/data/index.ts', compiled)).toEqual(['@org/data']);
    expect(namesOf('/ws/libs/data/internal.ts', compiled)).toEqual(['@org/data']);
    expect(namesOf('/ws/other/x.ts', compiled)).toEqual([]);
    // A folder whose name only starts with the key's is no index of it.
    expect(namesOf('/ws/libs/datakit/index.ts', compiled)).toEqual([]);

    expect(isSharedCompiled('/ws/libs/data/internal.ts', compiled)).toBe(true);
    expect(isSharedCompiled('/ws/libs/datakit/x.ts', compiled)).toBe(false);
  });

  it('keeps the mapping order, so the first matching entry comes first', () => {
    const file = '/ws/libs/ui/button.ts';
    const broadFirst = { '/ws/libs/*': '@org/*', '/ws/libs/ui/*': '@ui/*' };
    const narrowFirst = { '/ws/libs/ui/*': '@ui/*', '/ws/libs/*': '@org/*' };

    expect(namesOf(file, compileMappings(broadFirst))).toEqual(['@org/ui/button', '@ui/button']);
    expect(namesOf(file, compileMappings(narrowFirst))).toEqual(['@ui/button', '@org/ui/button']);
  });
});
