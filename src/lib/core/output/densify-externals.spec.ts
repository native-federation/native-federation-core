import { describe, expect, it } from 'vitest';
import { densifyExternals } from './densify-externals.js';
import type { SharedInfo, DenseSharedInfo } from '../../domain/core/federation-info.contract.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';

function flat(
  packageName: string,
  outFileName: string,
  overrides: Partial<SharedInfo> = {}
): SharedInfo {
  return {
    singleton: true,
    strictVersion: true,
    requiredVersion: '^1.0.0',
    version: '1.2.3',
    packageName,
    outFileName,
    ...overrides,
  };
}

describe('densifyExternals', () => {
  it('collapses a primary + its secondaries into one dense object with correct entries', () => {
    const result = densifyExternals(
      [
        flat('@angular/common', 'common.js'),
        flat('@angular/common/http', 'common-http.js'),
        flat('@angular/common/locales', 'common-locales.js'),
      ],
      inferPackageFromSecondary
    );

    expect(result).toHaveLength(1);
    const dense = result[0] as DenseSharedInfo;
    expect(dense.packageName).toBe('@angular/common');
    expect(dense.entries).toEqual({
      '@angular/common': 'common.js',
      '@angular/common/http': 'common-http.js',
      '@angular/common/locales': 'common-locales.js',
    });
  });

  it('produces a single-key entries map for a single-entry package', () => {
    const result = densifyExternals([flat('tslib', 'tslib.js')], inferPackageFromSecondary);

    expect(result).toHaveLength(1);
    const dense = result[0] as DenseSharedInfo;
    expect(dense.packageName).toBe('tslib');
    expect(dense.entries).toEqual({ tslib: 'tslib.js' });
  });

  it('densifies shared mapping entries', () => {
    const result = densifyExternals(
      [flat('@myorg/utils', 'utils.js'), flat('@myorg/utils/testing', 'utils-testing.js')],
      inferPackageFromSecondary
    );

    expect(result).toHaveLength(1);
    expect((result[0] as DenseSharedInfo).entries).toEqual({
      '@myorg/utils': 'utils.js',
      '@myorg/utils/testing': 'utils-testing.js',
    });
  });

  it('passes entry points with one version through as one record', () => {
    const shared = [flat('rxjs', 'rxjs.js'), flat('rxjs/operators', 'rxjs-operators.js')];

    expect(densifyExternals(shared, inferPackageFromSecondary)).toHaveLength(1);
  });

  // Guards the denylist: a field the densifier does not know about must not be silently merged.
  it('splits on a metadata field it has no special handling for', () => {
    const result = densifyExternals(
      [
        flat('rxjs', 'rxjs.js', { future: 1 } as Partial<SharedInfo>),
        flat('rxjs/operators', 'rxjs-operators.js', { future: 2 } as Partial<SharedInfo>),
      ],
      inferPackageFromSecondary
    );

    expect(result).toHaveLength(2);
  });

  it('groups entries whose optional fields were added in a different order', () => {
    const a = { ...flat('rxjs', 'rxjs.js'), shareScope: 's', pool: 'p' };
    const b = {
      ...flat('rxjs/operators', 'rxjs-operators.js'),
      pool: 'p',
      shareScope: 's',
    };

    expect(densifyExternals([a, b], inferPackageFromSecondary)).toHaveLength(1);
  });

  it('keeps the first dev hint when merging, without letting it split the group', () => {
    const result = densifyExternals(
      [
        flat('rxjs', 'rxjs.js', { dev: { entryPoint: 'rxjs/index.js' } }),
        flat('rxjs/operators', 'rxjs-operators.js', {
          dev: { entryPoint: 'rxjs/operators/index.js' },
        }),
      ],
      inferPackageFromSecondary
    );

    expect(result).toHaveLength(1);
    expect(result[0]!.dev).toEqual({ entryPoint: 'rxjs/index.js' });
  });

  // Discussion #176: mapping names can mark a domain rather than one package.
  it('groups a mapping under its declared package', () => {
    const result = densifyExternals(
      [
        flat('@shared/components/table', 'table.js'),
        flat('@shared/components/collapse', 'collapse.js'),
        flat('@shared/components/table/row', 'table-row.js'),
      ],
      name =>
        new Map([
          ['@shared/components/table', '@shared/components/table'],
          ['@shared/components/collapse', '@shared/components/collapse'],
          ['@shared/components/table/row', '@shared/components/table'],
        ]).get(name)!
    ) as DenseSharedInfo[];

    expect(result.map(d => [d.packageName, Object.keys(d.entries)])).toEqual([
      ['@shared/components/table', ['@shared/components/table', '@shared/components/table/row']],
      ['@shared/components/collapse', ['@shared/components/collapse']],
    ]);
  });

  it('emits only dense objects, never an outFileName', () => {
    const result = densifyExternals(
      [flat('tslib', 'tslib.js'), flat('rxjs', 'rxjs.js')],
      inferPackageFromSecondary
    );

    for (const entry of result) {
      expect(entry).toHaveProperty('entries');
      expect(entry).not.toHaveProperty('outFileName');
    }
  });

  it('preserves first-seen order across dense groups', () => {
    const result = densifyExternals(
      [
        flat('tslib', 'tslib.js'),
        flat('rxjs', 'rxjs.js'),
        flat('@angular/common', 'common.js'),
        flat('@angular/common/http', 'common-http.js'),
      ],
      inferPackageFromSecondary
    );

    expect(result.map(r => r.packageName)).toEqual(['tslib', 'rxjs', '@angular/common']);
  });
});
