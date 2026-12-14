import { describe, expect, it, vi } from 'vitest';
import type { DenseSharedInfo } from '../../domain/core/federation-info.contract.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';

vi.mock('./write-federation-info.js', () => ({ writeFederationInfo: vi.fn() }));
vi.mock('./write-import-map.js', () => ({ writeImportMapCore: vi.fn() }));

const { writeFederationOutputs } = await import('./write-federation-outputs.js');
const { writeFederationInfo } = await import('./write-federation-info.js');
const { writeImportMapCore } = await import('./write-import-map.js');

const fedOptions = (): NormalizedFederationOptions =>
  ({ workspaceRoot: '/ws', outputPath: 'dist' }) as NormalizedFederationOptions;

const record = (
  packageName: string,
  entries: Record<string, string>,
  chunks?: DenseSharedInfo['chunks']
): DenseSharedInfo => ({
  packageName,
  entries,
  ...(chunks && { chunks }),
  requiredVersion: '^1.0.0',
  singleton: false,
  strictVersion: false,
});

const info = (fields: Partial<DenseFederationInfo>): DenseFederationInfo => ({
  name: 'mfe',
  shared: [],
  exposes: [],
  ...fields,
});

describe('writeFederationOutputs', () => {
  it('hands the federation info to writeFederationInfo', () => {
    const federationInfo = info({ name: 'shell' });
    const options = fedOptions();

    writeFederationOutputs(federationInfo, options);

    expect(writeFederationInfo).toHaveBeenCalledWith(federationInfo, options);
  });

  // core#248: an exposed bundle importing a shared mapping must resolve it through the static
  // importmap.json too, so every entry of every published record is listed, one each.
  it('maps the union of the published entries', () => {
    const options = fedOptions();

    writeFederationOutputs(
      info({
        shared: [
          record('@angular/core', {
            '@angular/core': 'core.js',
            '@angular/core/rxjs-interop': 'ri.js',
          }),
          record('@internal/logging', { '@internal/logging': 'logging.js' }),
        ],
      }),
      options
    );

    expect(writeImportMapCore).toHaveBeenCalledWith(
      expect.anything(),
      {
        '@angular/core': 'core.js',
        '@angular/core/rxjs-interop': 'ri.js',
        '@internal/logging': 'logging.js',
      },
      options,
      undefined
    );
  });

  // A relative chunk import resolves without the import map, so it gets no row.
  it('maps no chunk imported relatively', () => {
    writeFederationOutputs(
      info({
        shared: [
          record('@angular/core', { '@angular/core': 'core.js' }, [
            ['./chunk-NUORN2G7.js', 'chunk-NUORN2G7.js', 'eager'],
          ]),
        ],
      }),
      fedOptions()
    );

    expect(vi.mocked(writeImportMapCore).mock.lastCall![1]).toEqual({
      '@angular/core': 'core.js',
    });
  });

  // features.chunksInImportMap: every bare chunk specifier an owner lists, once each.
  it('maps every bare chunk specifier the owners list, an .mjs file included', () => {
    writeFederationOutputs(
      info({
        shared: [
          record('@angular/core', { '@angular/core': 'core.js' }, [
            ['chunk-NUORN2G7', 'chunk-NUORN2G7.js', 'eager'],
            ['chunk-YSTJXBMP', 'chunk-YSTJXBMP.js', 'eager'],
          ]),
        ],
        exposes: [
          {
            key: './Home',
            outFileName: 'Home.js',
            chunks: [
              ['chunk-AB12', 'chunk-AB12.mjs', 'eager'],
              ['chunk-NUORN2G7', 'chunk-NUORN2G7.js', 'lazy'],
            ],
          },
        ],
      }),
      fedOptions()
    );

    expect(vi.mocked(writeImportMapCore).mock.lastCall![1]).toEqual({
      '@angular/core': 'core.js',
      'chunk-AB12': 'chunk-AB12.mjs',
      'chunk-NUORN2G7': 'chunk-NUORN2G7.js',
      'chunk-YSTJXBMP': 'chunk-YSTJXBMP.js',
    });
  });

  it('threads the integrity map through to the import map', () => {
    const options = fedOptions();
    const integrity = { 'core.js': 'sha384-abc' };

    writeFederationOutputs(info({ name: 'shell', integrity }), options);

    expect(writeImportMapCore).toHaveBeenCalledWith(expect.anything(), {}, options, integrity);
  });
});
