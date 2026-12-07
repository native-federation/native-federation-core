import { describe, expect, it } from 'vitest';
import { packageSources } from './package-config.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';

describe('packageSources', () => {
  it('picks the main entry wherever it is listed', () => {
    const sources = packageSources(
      ['rxjs/operators', 'rxjs', 'rxjs/ajax'],
      inferPackageFromSecondary
    );
    expect([...sources]).toEqual([['rxjs', 'rxjs']]);
  });

  it('picks the first entry point listed when there is no main entry', () => {
    const sources = packageSources(['@org/ui/table', '@org/ui/button'], inferPackageFromSecondary);
    expect([...sources]).toEqual([['@org/ui', '@org/ui/table']]);
  });

  // Mappings outside a .package() declaration are their own package.
  it('keeps every name apart under an identity grouping', () => {
    const sources = packageSources(['@org/ui/table', '@org/ui/button'], name => name);
    expect([...sources]).toEqual([
      ['@org/ui/table', '@org/ui/table'],
      ['@org/ui/button', '@org/ui/button'],
    ]);
  });
});
