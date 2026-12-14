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
  chunkImportPrefix: '@nf-internal',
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

  // core#248: an exposed bundle imports its chunks as `@nf-internal/...`, so the static import map
  // needs every chunk an owner map lists, exposed modules and shared records alike, once each.
  it('takes the chunks from the owner maps of the federation info', () => {
    const options = fedOptions();

    writeFederationOutputs(
      info({
        shared: [
          record(
            '@angular/core',
            { '@angular/core': 'core.js' },
            { initial: ['chunk-NUORN2G7.js', 'chunk-YSTJXBMP.js'] }
          ),
          record('rxjs', { rxjs: 'rxjs.js' }),
        ],
        exposes: [
          {
            key: './Home',
            outFileName: 'Home.js',
            chunks: { lazy: ['chunk-NUORN2G7.js'] },
          },
        ],
      }),
      options
    );

    expect(vi.mocked(writeImportMapCore).mock.lastCall![1]).toEqual({
      '@angular/core': 'core.js',
      rxjs: 'rxjs.js',
      '@nf-internal/chunk-NUORN2G7': 'chunk-NUORN2G7.js',
      '@nf-internal/chunk-YSTJXBMP': 'chunk-YSTJXBMP.js',
    });
  });

  // The import name is derived from the prefix on the info and the file, extension dropped.
  it('maps a chunk under a custom prefix, an .mjs file included', () => {
    writeFederationOutputs(
      info({
        chunkImportPrefix: '@acme-chunks',
        exposes: [
          { key: './Home', outFileName: 'Home.js', chunks: { initial: ['chunk-AB12.mjs'] } },
        ],
      }),
      fedOptions()
    );

    expect(vi.mocked(writeImportMapCore).mock.lastCall![1]).toEqual({
      '@acme-chunks/chunk-AB12': 'chunk-AB12.mjs',
    });
  });

  it('threads the integrity map through to the import map', () => {
    const options = fedOptions();
    const integrity = { 'core.js': 'sha384-abc' };

    writeFederationOutputs(info({ name: 'shell', integrity }), options);

    expect(writeImportMapCore).toHaveBeenCalledWith(expect.anything(), {}, options, integrity);
  });
});
