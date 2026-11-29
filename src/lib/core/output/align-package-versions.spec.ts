import { describe, expect, it } from 'vitest';
import { alignPackageVersions } from './align-package-versions.js';
import type { SharedInfo } from '../../domain/core/federation-info.contract.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';

function flat(packageName: string, version: string): SharedInfo {
  return {
    singleton: true,
    strictVersion: true,
    requiredVersion: `^${version}`,
    version,
    packageName,
    outFileName: `${packageName.replace(/\//g, '_')}.js`,
  };
}

const versions = (shared: SharedInfo[]) =>
  shared.map(s => [s.packageName, s.version, s.requiredVersion]);

describe('alignPackageVersions', () => {
  // The main entry wins even when a secondary is listed before it.
  it("gives every entry point the main entry's version, wherever it is listed", () => {
    const shared = [flat('rxjs/operators', '6.6.7'), flat('rxjs', '7.8.1'), flat('tslib', '2.6.0')];

    expect(versions(alignPackageVersions(shared, inferPackageFromSecondary))).toEqual([
      ['rxjs/operators', '7.8.1', '^7.8.1'],
      ['rxjs', '7.8.1', '^7.8.1'],
      ['tslib', '2.6.0', '^2.6.0'],
    ]);
  });

  it('takes the first entry point listed when the main entry is not published', () => {
    const shared = [flat('@org/lib/b', '2.0.0'), flat('@org/lib/a', '1.0.0')];

    expect(versions(alignPackageVersions(shared, inferPackageFromSecondary))).toEqual([
      ['@org/lib/b', '2.0.0', '^2.0.0'],
      ['@org/lib/a', '2.0.0', '^2.0.0'],
    ]);
  });

  // Mappings pass their declared package; an undeclared mapping is its own package, so two
  // mappings under one npm-style name keep their own versions.
  it('groups by the package the caller names', () => {
    const shared = [flat('@org/ui/table', '1.0.0'), flat('@org/ui/button', '3.0.0')];

    expect(versions(alignPackageVersions(shared, name => name))).toEqual([
      ['@org/ui/table', '1.0.0', '^1.0.0'],
      ['@org/ui/button', '3.0.0', '^3.0.0'],
    ]);
  });

  it('returns entry points that already agree as the same objects', () => {
    const shared = [flat('rxjs', '7.8.1'), flat('rxjs/operators', '7.8.1')];

    const aligned = alignPackageVersions(shared, inferPackageFromSecondary);

    expect(aligned[0]).toBe(shared[0]);
    expect(aligned[1]).toBe(shared[1]);
  });
});
