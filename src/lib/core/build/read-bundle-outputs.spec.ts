import { describe, expect, expectTypeOf, it } from 'vitest';
import { readBundleOutputs } from './read-bundle-outputs.js';
import type { NFBundleOutput, NFBundleResult } from '../../domain/core/build-adapter.contract.js';

const entry = (fileName: string, outName: string): NFBundleOutput => ({
  fileName,
  kind: 'entry',
  entry: outName,
});
const chunk = (fileName: string): NFBundleOutput => ({ fileName, kind: 'chunk' });
const asset = (fileName: string): NFBundleOutput => ({ fileName, kind: 'asset' });
const result = (outputs: NFBundleOutput[], inputs: string[] = []): NFBundleResult => ({
  outputs,
  inputs,
});

describe('readBundleOutputs', () => {
  it('splits the outputs into entries by outName, chunks and other files', () => {
    const read = readBundleOutputs(
      result([
        entry('/d/main-AB12CD.js', 'main.js'),
        chunk('/d/chunk-AAAA1111.js'),
        asset('/d/chunk-AAAA1111.js.map'),
        asset('/d/styles.css'),
      ]),
      ['main.js']
    );

    expect(read).toEqual({
      entries: new Map([['main.js', '/d/main-AB12CD.js']]),
      chunks: ['/d/chunk-AAAA1111.js'],
      assets: ['/d/chunk-AAAA1111.js.map', '/d/styles.css'],
    });
  });

  // core#193: by name, a bundler's `chunk-<hash>` file would read as the exposed './chunk'.
  it('reads which file is an entry from its kind, never from its name', () => {
    const read = readBundleOutputs(
      result([entry('/d/chunk-AAAA1111.js', 'chunk.js'), chunk('/d/chunk.js')]),
      ['chunk.js']
    );

    expect(read.entries.get('chunk.js')).toBe('/d/chunk-AAAA1111.js');
    expect(read.chunks).toEqual(['/d/chunk.js']);
  });

  // A worker nothing imports is reported as an asset, so core never renames it.
  it('keeps a script reported as an asset out of the chunks', () => {
    const read = readBundleOutputs(
      result([entry('/d/main.js', 'main.js'), asset('/d/worker-AAAA1111.js')]),
      ['main.js']
    );

    expect(read.chunks).toEqual([]);
    expect(read.assets).toEqual(['/d/worker-AAAA1111.js']);
  });

  // A stylesheet or map reported as a chunk would be renamed and rewritten as a script. A bundler
  // may also set the entry point on the CSS it extracts from an entry: copied over as is, the
  // stylesheet would silently replace the script as the published entry.
  it.each([
    [chunk('/d/chunk-AAAA1111.css')],
    [chunk('/d/chunk-AAAA1111.js.map')],
    [entry('/d/main-BBBB2222.css', 'main.js')],
  ])('throws for an output that is not a script (%o)', output => {
    expect(() =>
      readBundleOutputs(result([entry('/d/main.js', 'main.js'), output]), ['main.js'])
    ).toThrow(
      `NFBuildAdapter.build reported '${output.fileName}' with kind '${output.kind}', but it is ` +
        "not a script; report it as an 'asset'."
    );
  });

  it('throws for a result without inputs', () => {
    expect(() => readBundleOutputs({ outputs: [] } as never, [])).toThrow('{ outputs, inputs }');
  });

  it('throws when two outputs name the same entry', () => {
    expect(() =>
      readBundleOutputs(
        result([entry('/d/Cmp-AAAA1111.js', 'Cmp.js'), entry('/d/Cmp-BBBB2222.js', 'Cmp.js')]),
        ['Cmp.js']
      )
    ).toThrow(
      "NFBuildAdapter.build returned two results for entry 'Cmp.js': '/d/Cmp-AAAA1111.js' and '/d/Cmp-BBBB2222.js'."
    );
  });

  // Renamed twice, the file would be gone the second time: unlink fails with ENOENT.
  it.each([
    ['as a chunk twice', '/d/chunk-AAAA1111.js', [chunk('/d/chunk-AAAA1111.js')]],
    ['as an entry and a chunk', '/d/main.js', []],
  ])('throws for a file reported %s', (_label, fileName, outputs) => {
    expect(() =>
      readBundleOutputs(result([entry('/d/main.js', 'main.js'), ...outputs, chunk(fileName)]), [
        'main.js',
      ])
    ).toThrow(`NFBuildAdapter.build reported '${fileName}' twice.`);
  });

  // A plain-JS adapter may pass a kind the type does not have, and a chunk filed as an asset would
  // never be renamed.
  it('throws for an unknown kind', () => {
    const output = { fileName: '/d/main.js.map', kind: 'sourcemap' } as unknown as NFBundleOutput;

    expect(() =>
      readBundleOutputs(result([entry('/d/main.js', 'main.js'), output]), ['main.js'])
    ).toThrow(
      "NFBuildAdapter.build reported '/d/main.js.map' with kind 'sourcemap'; use 'entry', 'chunk' or 'asset'."
    );
  });

  it('throws for an outName no output names', () => {
    expect(() =>
      readBundleOutputs(result([entry('/d/other.js', 'other.js')]), ['other.js', 'rxjs.js'])
    ).toThrow(
      "NFBuildAdapter.build reported no output with kind 'entry' and entry 'rxjs.js'; it reported entry 'other.js'."
    );
  });

  // A plain-JS adapter that leaves `entry` off trips the same throw.
  it('throws for an outName when the entry output carries no entry', () => {
    const unnamed = { fileName: '/d/main.js', kind: 'entry' } as unknown as NFBundleOutput;

    expect(() => readBundleOutputs(result([unnamed]), ['main.js'])).toThrow(
      "NFBuildAdapter.build reported no output with kind 'entry' and entry 'main.js'"
    );
  });

  // Else such an output would silently become a chunk.
  it('throws for an entry no EntryPoint.outName asks for', () => {
    expect(() =>
      readBundleOutputs(result([entry('/d/main.js', 'main.js'), entry('/d/lazy.js', 'lazy.js')]), [
        'main.js',
      ])
    ).toThrow(
      "NFBuildAdapter.build reported entry 'lazy.js', which no EntryPoint.outName asks for"
    );
  });

  it('throws for a relative fileName', () => {
    expect(() => readBundleOutputs(result([entry('main.js', 'main.js')]), ['main.js'])).toThrow(
      "NFBuildAdapter.build returned a relative fileName 'main.js'; it must be absolute."
    );
  });

  // A bundler may key its inputs relative to its working directory.
  it('throws for a relative input', () => {
    expect(() =>
      readBundleOutputs(result([entry('/d/main.js', 'main.js')], ['/ws/src/a.ts', 'src/b.ts']), [
        'main.js',
      ])
    ).toThrow("NFBuildAdapter.build returned a relative input 'src/b.ts'; it must be absolute.");
  });

  it('accepts an empty inputs list', () => {
    expect(() =>
      readBundleOutputs(result([entry('/d/main.js', 'main.js')], []), ['main.js'])
    ).not.toThrow();
  });

  it('throws on a 4.x result, an array of files', () => {
    const legacy = [{ fileName: '/d/main.js' }] as unknown as NFBundleResult;

    expect(() => readBundleOutputs(legacy, ['main.js'])).toThrow(
      'NFBuildAdapter.build must resolve to { outputs, inputs } (NFBundleResult).'
    );
  });

  // The public-api snapshot lists names only.
  it('types an entry output as requiring entry', () => {
    expectTypeOf<Extract<NFBundleOutput, { kind: 'entry' }>>().toEqualTypeOf<{
      fileName: string;
      kind: 'entry';
      entry: string;
    }>();
    // @ts-expect-error `kind: 'entry'` requires `entry`.
    const unnamed: NFBundleOutput = { fileName: '/d/main.js', kind: 'entry' };
    expect(unnamed).toBeDefined();
  });
});
