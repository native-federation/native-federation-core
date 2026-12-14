import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DenseSharedInfo, OutputFile } from '../../domain/core/federation-info.contract.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered, type FlatEntry } from '../../config/__test-helpers__/shared-packages.js';
import type { NormalizedFederationOptions } from '../../domain/core/federation-options.contract.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { logger } from '../../utils/logger.js';
import type { DenseFederationInfo } from './write-federation-info.js';
import { findUnresolvedImportsCore, validateBareImports } from './validate-bare-imports.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';
import type { FederationCache, Unpublished } from '../../domain/core/federation-cache.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';

const OUT = path.resolve('/ws/dist');
const out = (file: string) => path.join(OUT, file);

function shared(packageName: string, outFileName: string): DenseSharedInfo {
  return {
    singleton: true,
    strictVersion: true,
    requiredVersion: '^1.0.0',
    version: '1.0.0',
    packageName,
    entries: { [packageName]: outFileName },
  };
}

function ext(overrides: Partial<FlatEntry> = {}): FlatEntry {
  return {
    singleton: true,
    strictVersion: true,
    requiredVersion: '^1.0.0',
    chunks: true,
    build: 'package',
    ...overrides,
  } as FlatEntry;
}

// `shared` is given per specifier.
function makeConfig({
  shared = {},
  ...overrides
}: Omit<Partial<NormalizedFederationConfig>, 'shared'> & {
  shared?: Record<string, FlatEntry>;
} = {}): NormalizedFederationConfig {
  return {
    name: 'host',
    exposes: {},
    shared: clustered(shared),
    sharedMappings: {},
    externals: [],
    platform: 'browser',
    chunkNames: { importPrefix: '@nf-internal', filePrefix: 'chunk-' },
    features: {
      integrityHashes: false,
      strictImports: false,
    },
    ...overrides,
  };
}

function info(overrides: Partial<DenseFederationInfo> = {}): DenseFederationInfo {
  return { name: 'host', chunkImportPrefix: '@nf-internal', shared: [], exposes: [], ...overrides };
}

// The files the build reported writing; what is scanned no longer depends on remoteEntry.json.
const browser = (...fileNames: string[]): OutputFile[] =>
  fileNames.map(fileName => ({ fileName, platform: 'browser' }));
const node = (...fileNames: string[]): OutputFile[] =>
  fileNames.map(fileName => ({ fileName, platform: 'node' }));

const FULL = { fullReport: true };
const REBUILD = { fullReport: false };

const unresolvedImports = (
  io: FileReaderPort,
  outputDir: string,
  files: OutputFile[],
  config: NormalizedFederationConfig,
  federationInfo: DenseFederationInfo
) => findUnresolvedImportsCore(io, outputDir, files, config, federationInfo).unresolved;

describe('findUnresolvedImportsCore', () => {
  // core#168 case 1: provideAnimationsAsync() lazily imports a secondary the scan pruned.
  it('reports a lazily imported secondary of a shared package that was not published', () => {
    const io = createMemoryIo()
      .setFile(
        out('_angular_platform_browser_animations_async.js'),
        `import "@angular/core"; const l = () => import("@angular/animations/browser");`
      )
      .setFile(out('_angular_animations.js'), `export const a = 1;`)
      .setFile(out('_angular_core.js'), `export const c = 1;`);
    const config = makeConfig({
      shared: {
        '@angular/animations': ext(),
        '@angular/core': ext(),
        '@angular/platform-browser/animations/async': ext(),
      },
    });

    const result = unresolvedImports(
      io,
      OUT,
      browser(
        '_angular_animations.js',
        '_angular_core.js',
        '_angular_platform_browser_animations_async.js'
      ),
      config,
      info({
        shared: [
          shared('@angular/animations', '_angular_animations.js'),
          shared('@angular/core', '_angular_core.js'),
          shared(
            '@angular/platform-browser/animations/async',
            '_angular_platform_browser_animations_async.js'
          ),
        ],
      })
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      specifier: '@angular/animations/browser',
      importers: ['_angular_platform_browser_animations_async.js'],
    });
    expect(result[0]!.reason).toContain(
      "Add 'browser' to secondaries.include of '@angular/animations'"
    );
  });

  describe('an entry point the walk reached but did not publish', () => {
    const reasonFor = (unpublished: Unpublished) => {
      const io = createMemoryIo().setFile(out('main.js'), `import "p/a";`);
      const config = makeConfig({ shared: { p: ext() } });
      const scan = findUnresolvedImportsCore(io, OUT, browser('main.js'), config, info(), {
        'p/a': unpublished,
      });
      return scan.unresolved[0]!.reason;
    };

    it('names the exclude that leaves it out, and the importer', () => {
      expect(reasonFor({ reason: 'excluded', importer: 'src/main.ts' })).toBe(
        "'p' is shared, but its secondaries.exclude leaves out 'a'. 'src/main.ts' imports it. " +
          'Remove it from exclude, or stop importing it.'
      );
    });

    it('names the exports that do not export it', () => {
      expect(reasonFor({ reason: 'unexported', importer: 'src/main.ts' })).toContain(
        "its package.json exports do not export 'a'"
      );
    });

    it('says no file resolves it', () => {
      expect(reasonFor({ reason: 'unresolved', importer: 'src/main.ts' })).toContain(
        "no file resolves 'p/a'"
      );
    });
  });

  it('accepts every key a dense group declares', () => {
    const io = createMemoryIo().setFile(
      out('a.js'),
      `import "@angular/common/http"; import "@angular/common";`
    );

    const result = unresolvedImports(
      io,
      OUT,
      browser('a.js'),
      makeConfig(),
      info({
        shared: [
          {
            singleton: true,
            strictVersion: true,
            requiredVersion: '^1.0.0',
            packageName: '@angular/common',
            entries: { '@angular/common': 'a.js', '@angular/common/http': 'b.js' },
          },
        ],
      })
    );

    expect(result).toEqual([]);
  });

  // `externals` is the opt-out: kept as an import, never published, provided by someone else.
  it('lets externals opt out, with subpath and wildcard matching', () => {
    const io = createMemoryIo().setFile(
      out('Component.js'),
      `import "host-sdk"; import "host-sdk/events"; import "@icons/home.svg"; import "other";`
    );

    const result = unresolvedImports(
      io,
      OUT,
      browser('Component.js'),
      makeConfig({ externals: ['host-sdk', '@icons/*.svg'] }),
      info({ exposes: [{ key: './Component', outFileName: 'Component.js' }] })
    );

    expect(result.map(r => r.specifier)).toEqual(['other']);
    expect(result[0]!.reason).toContain("add it to 'externals'");
  });

  it('lets a scoped external cover its subpaths but not a lookalike package', () => {
    const io = createMemoryIo().setFile(
      out('Component.js'),
      `import "@host/sdk/events"; import "@host/sdk-extra";`
    );

    const result = unresolvedImports(
      io,
      OUT,
      browser('Component.js'),
      makeConfig({ externals: ['@host/sdk'] }),
      info({ exposes: [{ key: './Component', outFileName: 'Component.js' }] })
    );

    expect(result.map(r => r.specifier)).toEqual(['@host/sdk-extra']);
  });

  // Output captured once per bundler from the same entry: hand-written fixtures are not minified,
  // and Rolldown writes the dynamic import as a backtick literal.
  it.each([
    [
      'esbuild 0.28.2',
      'export*from"@angular/common/http";import{a as e}from"@angular/common/testing";import"@angular/common";var o=()=>import("@angular/common/locales/de");export{e as a,o as l};',
    ],
    [
      'rolldown 1.2.14',
      'import{a as e}from"@angular/common/testing";import"@angular/common";export*from"@angular/common/http";const t=()=>import(`@angular/common/locales/de`);export{e as a,t as l};',
    ],
  ])('reads real minified %s output, re-exports and dynamic imports included', (_, bundle) => {
    const io = createMemoryIo().setFile(out('main.js'), bundle);

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js'),
      makeConfig({ shared: { '@angular/common': ext() } }),
      info({ shared: [shared('@angular/common', 'common.js')] })
    );

    expect(result.map(r => r.specifier)).toEqual([
      '@angular/common/http',
      '@angular/common/locales/de',
      '@angular/common/testing',
    ]);
  });

  // A documented limitation (AGENTS.md, "Unresolvable bare imports"): only ESM imports are read.
  // A bundler's require shim keeps a CommonJS require of a bare import as a call the lexer never
  // sees, so this pins it: reporting it has to be a deliberate change.
  it('does not report a CommonJS require of a bare import', () => {
    const bundle =
      'var e=__require("@angular/common/testing");import"@angular/common";export{e as a};';
    const io = createMemoryIo().setFile(out('main.js'), bundle);

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js'),
      makeConfig({ shared: { '@angular/common': ext() } }),
      info({ shared: [shared('@angular/common', 'common.js')] })
    );

    expect(result).toEqual([]);
  });

  it('accepts the chunks an owner map lists, whichever owner lists them', () => {
    const io = createMemoryIo()
      .setFile(out('main.js'), `import "@nf-internal/chunk-A"; import "@nf-internal/chunk-B";`)
      .setFile(out('chunk-A.js'), `export {};`)
      .setFile(out('chunk-B.js'), `export {};`);

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js', 'chunk-A.js', 'chunk-B.js'),
      makeConfig(),
      info({
        exposes: [
          {
            key: './main',
            outFileName: 'main.js',
            chunks: { initial: ['chunk-B.js'] },
          },
        ],
        shared: [
          {
            ...shared('rxjs', 'rxjs.js'),
            chunks: { lazy: ['chunk-A.js'] },
          },
        ],
      })
    );

    expect(result).toEqual([]);
  });

  // validateBareImports decides that such a name fails; the scan only finds and explains it.
  it('reports a chunk no owner map lists as an unresolved import', () => {
    const io = createMemoryIo()
      .setFile(out('main.js'), `import "@nf-internal/chunk-X";`)
      .setFile(out('chunk-X.js'), `export {};`);

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js', 'chunk-X.js'),
      makeConfig(),
      info({ exposes: [{ key: './main', outFileName: 'main.js' }] })
    );

    expect(result.map(r => [r.specifier, r.importers])).toEqual([
      ['@nf-internal/chunk-X', ['main.js']],
    ]);
    expect(result[0]!.reason).toContain('No record in remoteEntry.json lists this chunk');
    expect(result[0]!.reason).toContain('did not return the chunk');
  });

  // The info's import prefix decides which bare names are chunks, so an unlisted
  // name under it fails like W4, and '@nf-internal' becomes an ordinary package scope.
  it('classifies chunk imports by the import prefix of the federation info', () => {
    const io = createMemoryIo().setFile(
      out('main.js'),
      `import "@acme-chunks/chunk-X"; import "@nf-internal/chunk-Y";`
    );

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js'),
      makeConfig(),
      info({
        chunkImportPrefix: '@acme-chunks',
        exposes: [{ key: './main', outFileName: 'main.js' }],
      })
    );

    expect(result.map(r => [r.specifier, r.kind])).toEqual([
      ['@acme-chunks/chunk-X', 'unlisted-chunk'],
      ['@nf-internal/chunk-Y', 'unresolved'],
    ]);
  });

  // A listed file declares only its name under the info's prefix: built code that imports it
  // under another prefix is no listed chunk.
  it('reports a listed chunk imported under another prefix than the info names', () => {
    const io = createMemoryIo().setFile(
      out('main.js'),
      `import "@acme-chunks/chunk-L"; import "@nf-internal/chunk-L";`
    );

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js'),
      makeConfig(),
      info({
        exposes: [{ key: './main', outFileName: 'main.js', chunks: { initial: ['chunk-L.js'] } }],
      })
    );

    expect(result.map(r => [r.specifier, r.kind])).toEqual([
      ['@acme-chunks/chunk-L', 'unresolved'],
    ]);
  });

  // Chunk imports are core's, so only the owner maps decide them. A broad
  // wildcard external is valid, but never hides an unlisted chunk (W4 fails it).
  it.each([['@*'], ['*']])('reports an unlisted chunk under the external %s', external => {
    const io = createMemoryIo().setFile(
      out('main.js'),
      `import "@nf-internal/chunk-X"; import "@nf-internal/chunk-L"; import "@acme/ui";`
    );

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js'),
      makeConfig({ externals: [external] }),
      info({
        exposes: [
          {
            key: './main',
            outFileName: 'main.js',
            chunks: { initial: ['chunk-L.js'] },
          },
        ],
      })
    );

    expect(result.map(r => [r.specifier, r.kind])).toEqual([
      ['@nf-internal/chunk-X', 'unlisted-chunk'],
    ]);
  });

  it('ignores relative, absolute, URL and computed specifiers', () => {
    const io = createMemoryIo().setFile(
      out('main.js'),
      `import "./x.js"; import "/abs.js"; import "https://cdn.example/x.js";
       const f = n => import(n); console.log(import.meta.url);`
    );

    const result = unresolvedImports(
      io,
      OUT,
      browser('main.js'),
      makeConfig(),
      info({ exposes: [{ key: './main', outFileName: 'main.js' }] })
    );

    expect(result).toEqual([]);
  });

  it('reports a Node built-in in a browser bundle and allows it in a node one', () => {
    const io = createMemoryIo()
      .setFile(out('browser-lib.js'), `import "fs"; import "node:path";`)
      .setFile(out('node-lib.js'), `import "fs"; import "node:path";`)
      .setFile(out('node-chunk.js'), `import "crypto";`);
    const config = makeConfig({
      shared: { 'browser-lib': ext(), 'node-lib': ext() },
    });

    const result = unresolvedImports(
      io,
      OUT,
      [...browser('browser-lib.js'), ...node('node-lib.js', 'node-chunk.js')],
      config,
      info({
        shared: [shared('browser-lib', 'browser-lib.js'), shared('node-lib', 'node-lib.js')],
      })
    );

    expect(result.map(r => [r.specifier, r.importers])).toEqual([
      ['fs', ['browser-lib.js']],
      ['node:path', ['browser-lib.js']],
    ]);
    expect(result[0]!.reason).toContain(
      "Node.js built-in in a browser bundle: skip the package that imports it, or set the config's " +
        "platform: 'node'."
    );
  });

  // core#177: a chunk imported relatively may be named nowhere in remoteEntry.json. It is scanned
  // because the build reported writing it.
  it('scans a mapping chunk that remoteEntry.json does not name', () => {
    const io = createMemoryIo()
      .setFile(out('_my_org_ui.js'), `export * from "./chunk-UI.js";`)
      .setFile(out('chunk-UI.js'), `import "@angular/cdk/overlay";`);

    const result = unresolvedImports(
      io,
      OUT,
      browser('_my_org_ui.js', 'chunk-UI.js'),
      makeConfig({ shared: { '@angular/cdk': ext() } }),
      info({ shared: [shared('@my-org/ui', '_my_org_ui.js'), shared('@angular/cdk', 'cdk.js')] })
    );

    expect(result).toEqual([
      expect.objectContaining({ specifier: '@angular/cdk/overlay', importers: ['chunk-UI.js'] }),
    ]);
  });

  it('allows a Node built-in by the platform of the file that imports it', () => {
    const io = createMemoryIo()
      .setFile(out('chunk-N.js'), `import "crypto";`)
      .setFile(out('chunk-B.js'), `import "crypto";`);

    const result = unresolvedImports(
      io,
      OUT,
      [...node('chunk-N.js'), ...browser('chunk-B.js')],
      // A node config's exposed and mapping outputs are browser-built, so they are still checked.
      makeConfig({ platform: 'node', shared: { 'node-lib': ext() } }),
      info()
    );

    expect(result.map(r => [r.specifier, r.importers])).toEqual([['crypto', ['chunk-B.js']]]);
  });

  // Only an exact built-in name passes in a node file: nothing resolves 'process/browser' there.
  it('reports a node file import that only looks like a built-in', () => {
    const io = createMemoryIo().setFile(
      out('chunk-N.js'),
      `import "fs/promises"; import "process/browser"; import "events/x"; import "node:nope";`
    );

    const result = unresolvedImports(io, OUT, node('chunk-N.js'), makeConfig(), info());

    expect(result.map(r => r.specifier)).toEqual(['events/x', 'node:nope', 'process/browser']);
  });

  // 'buffer' is a built-in and also an npm polyfill; with 'buffer' shared, it is the polyfill.
  it('names a shared package before the built-in reading', () => {
    const io = createMemoryIo().setFile(out('chunk-B.js'), `import "buffer";`);

    const [unresolved] = unresolvedImports(
      io,
      OUT,
      browser('chunk-B.js'),
      makeConfig({ shared: { buffer: ext() } }),
      info()
    );

    expect(unresolved!.reason).toContain(
      "'buffer' is shared, but the import scan did not reach this entry point"
    );
  });

  // `shared` and `unpublished` are plain objects: a name on Object.prototype is not shared.
  it.each(['constructor', 'toString'])("does not read '%s' as shared or unpublished", name => {
    const io = createMemoryIo().setFile(out('chunk-B.js'), `import "${name}";`);

    const [unresolved] = unresolvedImports(
      io,
      OUT,
      browser('chunk-B.js'),
      makeConfig({ shared: { rxjs: ext() } }),
      info()
    );

    expect(unresolved!.specifier).toBe(name);
    expect(unresolved!.reason).not.toContain('is shared');
  });

  it('offers the npm polyfill reading only for an exact unprefixed built-in name', () => {
    const io = createMemoryIo().setFile(
      out('chunk-B.js'),
      `import "buffer"; import "node:buffer"; import "fs/promises";`
    );

    const result = unresolvedImports(io, OUT, browser('chunk-B.js'), makeConfig(), info());

    expect(result.map(r => [r.specifier, r.reason.includes('npm polyfill')])).toEqual([
      ['buffer', true],
      ['fs/promises', false],
      ['node:buffer', false],
    ]);
  });

  it('points a subpath of a shared mapping at the mapping', () => {
    const io = createMemoryIo().setFile(out('Component.js'), `import "@my-org/ui/button";`);

    const [unresolved] = unresolvedImports(
      io,
      OUT,
      browser('Component.js'),
      makeConfig({ sharedMappings: mappingPackages({ '@my-org/ui': '/ws/libs/ui/index.ts' }) }),
      info({
        shared: [shared('@my-org/ui', '_my_org_ui.js')],
        exposes: [{ key: './Component', outFileName: 'Component.js' }],
      })
    );

    expect(unresolved!.reason).toContain("Import the shared mapping '@my-org/ui' itself");
  });

  it('lists every importer once and scans only JavaScript', () => {
    const io = createMemoryIo()
      .setFile(out('a.js'), `import "missing"; import "missing";`)
      .setFile(out('b.js'), `import "missing";`)
      // Both would lex as an import, so they are left out only because they are not scripts.
      .setFile(out('styles.css'), `import "missing";`)
      .setFile(out('a.js.map'), `import "missing";`);

    const result = findUnresolvedImportsCore(
      io,
      OUT,
      browser('a.js', 'b.js', 'styles.css', 'a.js.map'),
      makeConfig(),
      info({
        shared: [shared('a', 'a.js'), shared('b', 'b.js'), shared('s', 'styles.css')],
      })
    );

    expect(result).toMatchObject({
      unresolved: [expect.objectContaining({ specifier: 'missing', importers: ['a.js', 'b.js'] })],
      dangling: [],
      unparsable: [],
    });
  });

  // validateOutputFiles reports it; scanning a same-named file elsewhere would check other bytes.
  it('skips a reported script that is not in the output folder', () => {
    const io = createMemoryIo().setFile(out('chunks/chunk-A.js'), `import "missing";`);

    const result = findUnresolvedImportsCore(io, OUT, browser('chunk-A.js'), makeConfig(), info());

    expect(result).toMatchObject({ unresolved: [], dangling: [], unparsable: [] });
  });

  // A relative import the browser resolves against the importer: a name no published file has
  // 404s, whether a rename missed the import or the adapter never reported the file.
  it('reports a relative import, static or dynamic, that names no published file', () => {
    const io = createMemoryIo().setFile(
      out('a.js'),
      "import './b.js'; import './gone.js'; export const l = () => import('./lazy.js');"
    );

    const { dangling } = findUnresolvedImportsCore(
      io,
      OUT,
      browser('a.js', 'b.js'),
      makeConfig(),
      info()
    );

    expect(dangling).toEqual([
      { importer: 'a.js', specifier: './gone.js' },
      { importer: 'a.js', specifier: './lazy.js' },
    ]);
  });

  it('accepts relative imports of published files, assets included', () => {
    const io = createMemoryIo().setFile(
      out('a.js'),
      "import './b.js'; import './a.css'; export const l = () => import('./b.js');"
    );

    const { dangling } = findUnresolvedImportsCore(
      io,
      OUT,
      browser('a.js', 'b.js', 'a.css'),
      makeConfig(),
      info()
    );

    expect(dangling).toEqual([]);
  });

  it.each(['./b.js?v=1', './b.js#y'])('accepts %s when b.js is published', specifier => {
    const io = createMemoryIo().setFile(out('a.js'), `import '${specifier}';`);

    const { dangling } = findUnresolvedImportsCore(
      io,
      OUT,
      browser('a.js', 'b.js'),
      makeConfig(),
      info()
    );

    expect(dangling).toEqual([]);
  });

  // Valid JS the lexer misreads: '/' after a block starts a regex, not a division.
  it('reports a script the lexer cannot parse instead of passing it', () => {
    const io = createMemoryIo().setFile(out('a.js'), 'import "missing"; )');

    const { unresolved, unparsable } = findUnresolvedImportsCore(
      io,
      OUT,
      browser('a.js'),
      makeConfig(),
      info()
    );

    expect(unresolved).toEqual([]);
    expect(unparsable).toEqual([{ fileName: 'a.js', error: expect.any(String) }]);
  });

  // core#300: a watch rebuild leaves the shared bundles alone, so lexing them again is wasted.
  describe('across builds', () => {
    // Holds the scans between builds, as validateBareImports does on the federation cache.
    type Cache = Pick<FederationCache, 'importScans'>;
    const scan = (
      io: ReturnType<typeof createMemoryIo>,
      cache: Cache,
      files: OutputFile[],
      config = makeConfig()
    ) => {
      const result = findUnresolvedImportsCore(
        io,
        OUT,
        files,
        config,
        info(),
        {},
        cache.importScans
      );
      cache.importScans = result.scans;
      return result;
    };

    const lexed = (readText: { mock: { calls: unknown[][] } }) =>
      readText.mock.calls.map(([file]) => path.basename(file as string));

    function twoFiles() {
      const io = createMemoryIo()
        .setFile(out('a.js'), `import "x";`)
        .setFile(out('b.js'), `import "y";`)
        .setMtime(out('a.js'), 1)
        .setMtime(out('b.js'), 1);
      return { io, cache: {} as Cache, files: browser('a.js', 'b.js') };
    }

    it('reads an unchanged file once and reports the same findings', () => {
      const { io, cache, files } = twoFiles();
      const first = scan(io, cache, files);
      const readText = vi.spyOn(io, 'readText');

      expect(scan(io, cache, files)).toEqual(first);
      expect(readText).not.toHaveBeenCalled();
    });

    // The relative imports are remembered too: the dangling check reads them on every build.
    it('reports a remembered dangling import again', () => {
      const io = createMemoryIo()
        .setFile(out('a.js'), `import './gone.js';`)
        .setMtime(out('a.js'), 1);
      const cache: Cache = {};
      scan(io, cache, browser('a.js'));

      expect(scan(io, cache, browser('a.js')).dangling).toEqual([
        { importer: 'a.js', specifier: './gone.js' },
      ]);
    });

    it.each([
      ['mtime', (io: ReturnType<typeof createMemoryIo>) => io.setMtime(out('a.js'), 2)],
      ['ctime', (io: ReturnType<typeof createMemoryIo>) => io.setCtime(out('a.js'), 2)],
      // Same mtime: memory IO keeps it across writes, as a coarse filesystem clock would.
      ['size', (io: ReturnType<typeof createMemoryIo>) => io.setFile(out('a.js'), `import "xx";`)],
    ])('reads a file again when its %s changes', (_, change) => {
      const { io, cache, files } = twoFiles();
      scan(io, cache, files);
      change(io);
      const readText = vi.spyOn(io, 'readText');

      scan(io, cache, files);

      expect(lexed(readText)).toEqual(['a.js']);
    });

    it('reports what an edited file imports now', () => {
      const { io, cache, files } = twoFiles();
      scan(io, cache, files);
      io.setFile(out('a.js'), `import "z";`).setMtime(out('a.js'), 2);

      const specifiers = scan(io, cache, files).unresolved.map(u => u.specifier);

      expect(specifiers).toEqual(['y', 'z']);
    });

    // Chunks are named after their content, so merging would grow the scans all session.
    it('keeps only the files of the last build', () => {
      const { io, cache, files } = twoFiles();
      scan(io, cache, files);
      scan(io, cache, browser('b.js'));

      expect(Object.keys(cache.importScans!)).toEqual([out('b.js')]);
    });

    // Only the lexing is remembered: what resolves depends on the config of each build.
    it('applies the current externals to a remembered file', () => {
      const { io, cache, files } = twoFiles();
      expect(scan(io, cache, files, makeConfig({ externals: ['x'] })).unresolved).toHaveLength(1);

      expect(scan(io, cache, files).unresolved.map(u => u.specifier)).toEqual(['x', 'y']);
    });

    it('reports a file the lexer cannot parse on every build', () => {
      const io = createMemoryIo().setFile(out('a.js'), 'import "x"; )');
      const cache: Cache = {};
      scan(io, cache, browser('a.js'));

      expect(scan(io, cache, browser('a.js')).unparsable).toHaveLength(1);
    });

    // lstat stamps the link, not the file it points at.
    it('reads a symlinked file on every build', () => {
      const io = createMemoryIo()
        .setFile('/elsewhere/a.js', `import "x";`)
        .setSymlink(out('a.js'), '/elsewhere/a.js');
      const cache: Cache = {};
      scan(io, cache, browser('a.js'));
      const readText = vi.spyOn(io, 'readText');

      scan(io, cache, browser('a.js'));

      expect(lexed(readText)).toEqual(['a.js']);
    });

    // Two writes within one clock tick leave the same stamp, so a fresh stamp proves nothing yet.
    it.each([
      ['mtime', (io: ReturnType<typeof createMemoryIo>) => io.setMtime(out('a.js'), Date.now())],
      // A copy that keeps the source's mtime still gets a new ctime.
      ['ctime', (io: ReturnType<typeof createMemoryIo>) => io.setCtime(out('a.js'), Date.now())],
    ])('reads a file with a %s under two seconds old again', (_, freshen) => {
      const { io, cache, files } = twoFiles();
      freshen(io);
      scan(io, cache, files);
      const readText = vi.spyOn(io, 'readText');

      scan(io, cache, files);

      expect(lexed(readText)).toEqual(['a.js']);
    });
  });
});

describe('validateBareImports', () => {
  // A list, since a test may set up two workspaces (one per federation cache).
  const workspaceRoots: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const root of workspaceRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  function setup(strictImports: boolean) {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-validate-'));
    workspaceRoots.push(workspaceRoot);
    fs.mkdirSync(path.join(workspaceRoot, 'dist'));
    fs.writeFileSync(path.join(workspaceRoot, 'dist', 'a.js'), `import "@angular/common/http";`);
    const config = makeConfig({ shared: { '@angular/common': ext() } });
    config.features.strictImports = strictImports;
    const fedOptions = {
      workspaceRoot,
      outputPath: 'dist',
      federationCache: {},
    } as NormalizedFederationOptions;
    const fedInfo = info({ shared: [shared('@angular/common', 'a.js')] });
    return { config, fedOptions, fedInfo, files: browser('a.js') };
  }

  it('warns on a full build without strictImports', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(false);

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("'@angular/common/http' will not resolve (imported by 'a.js')")
    );
  });

  it('fails the build with strictImports', () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(true);

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
      /\(features\.strictImports; set it to false to only warn\)\. See the errors above\.$/
    );
    expect(error).toHaveBeenCalledWith(expect.stringContaining('@angular/common/http'));
  });

  it('fails the build on an import that only an unnamed chunk makes', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { config, fedOptions, files } = setup(true);
    const dist = path.join(fedOptions.workspaceRoot, 'dist');
    fs.writeFileSync(path.join(dist, 'a.js'), `export * from "./chunk-X.js";`);
    fs.writeFileSync(path.join(dist, 'chunk-X.js'), `import "lodash";`);
    const fedInfo = info({ shared: [shared('@angular/common', 'a.js')] });

    expect(() =>
      validateBareImports(config, fedOptions, fedInfo, [...files, ...browser('chunk-X.js')], FULL)
    ).toThrow(/1 bare import/);
  });

  it('fails a full build on a relative import that names no published file', () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(false);
    fs.writeFileSync(
      path.join(fedOptions.workspaceRoot, 'dist', 'a.js'),
      "export const b = () => import('./b.js');"
    );

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
      /^1 relative import\(s\) name no published file\. See the errors above\.$/
    );
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("'a.js' imports './b.js', which names no published file")
    );
  });

  // Real files: the memory IO decodes with TextDecoder, which drops the BOM, while nodeIo keeps it
  // and es-module-lexer then finds no import that follows it directly.
  it('reads the imports of a script that starts with a BOM', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(false);
    fs.writeFileSync(
      path.join(fedOptions.workspaceRoot, 'dist', 'a.js'),
      '\uFEFFimport "@angular/common/http";'
    );

    validateBareImports(config, fedOptions, fedInfo, files, FULL);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("'@angular/common/http' will not resolve (imported by 'a.js')")
    );
  });

  // W11: the scan is the only way an edge goes unseen, so a file it cannot read is never passed.
  it('fails a full build on a file it could not scan, with or without strictImports', () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(false);
    fs.writeFileSync(path.join(fedOptions.workspaceRoot, 'dist', 'a.js'), 'import "x"; )');

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
      /^1 file\(s\) could not be scanned\. See the errors above\.$/
    );
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Could not scan 'a.js'"));
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('Core reads only ESM; report this to your build adapter.')
    );

    // It fails without strictImports too, so the message does not blame it.
    config.features.strictImports = true;
    expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
      /^1 file\(s\) could not be scanned\. See the errors above\.$/
    );
  });

  // A rebuild never fails, so watch mode keeps running; the next full build does.
  it('warns about a file it could not scan on a strict rebuild', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(true);
    fs.writeFileSync(path.join(fedOptions.workspaceRoot, 'dist', 'a.js'), 'import "x"; )');

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, REBUILD)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not scan 'a.js'"));
  });

  // W10 for W11: an unscanned file has no specifier, so it is never suppressed as unchanged.
  it('warns about a file it could not scan on every rebuild, and fails the next full build', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(false);
    fs.writeFileSync(path.join(fedOptions.workspaceRoot, 'dist', 'a.js'), 'import "x"; )');

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, REBUILD)).not.toThrow();
    expect(() => validateBareImports(config, fedOptions, fedInfo, files, REBUILD)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not scan 'a.js'"));

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
      /could not be scanned/
    );
  });

  it('logs a file it could not scan as an error with strictImports', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo, files } = setup(true);
    fs.writeFileSync(path.join(fedOptions.workspaceRoot, 'dist', 'a.js'), 'import "x"; )');

    expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
      /could not be scanned/
    );
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Could not scan 'a.js'"));
    expect(warn).not.toHaveBeenCalled();
  });

  it('names both problems when a strict build has an unresolved import and an unscanned file', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { config, fedOptions, fedInfo } = setup(true);
    fs.writeFileSync(path.join(fedOptions.workspaceRoot, 'dist', 'b.js'), 'import "x"; )');

    expect(() =>
      validateBareImports(config, fedOptions, fedInfo, browser('a.js', 'b.js'), FULL)
    ).toThrow(
      /^1 bare import\(s\) cannot be resolved from remoteEntry.json \(features\.strictImports; set it to false to only warn\) and 1 file\(s\) could not be scanned\. See the errors above\.$/
    );
  });

  // W4: an `@nf-internal` name no owner map lists has no import map key, so it can never load.
  describe('an unlisted chunk', () => {
    function withUnlistedChunk(strictImports: boolean) {
      const setupResult = setup(strictImports);
      const dist = path.join(setupResult.fedOptions.workspaceRoot, 'dist');
      fs.writeFileSync(path.join(dist, 'a.js'), `import "@nf-internal/chunk-X";`);
      fs.writeFileSync(path.join(dist, 'chunk-X.js'), `export {};`);
      return { ...setupResult, files: browser('a.js', 'chunk-X.js') };
    }

    it('fails a full build without strictImports', () => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = withUnlistedChunk(false);

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
        /^1 chunk\(s\) not listed in remoteEntry.json\. See the errors above\.$/
      );
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("'@nf-internal/chunk-X' will not resolve (imported by 'a.js')")
      );
    });

    // The wrapper takes the prefix from the federation info; on the default it would be an
    // ordinary unresolved import, which only warns.
    it('fails a full build under a custom prefix without strictImports', () => {
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = withUnlistedChunk(false);
      fs.writeFileSync(
        path.join(fedOptions.workspaceRoot, 'dist', 'a.js'),
        `import "@acme/chunk-X";`
      );
      fedInfo.chunkImportPrefix = '@acme';

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
        /^1 chunk\(s\) not listed in remoteEntry.json\. See the errors above\.$/
      );
    });

    it('fails a full build with strictImports', () => {
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = withUnlistedChunk(true);

      // The chunk fails without strictImports too, so the message does not blame it.
      expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
        /^1 chunk\(s\) not listed in remoteEntry.json\. See the errors above\.$/
      );
    });

    it('warns on a strict rebuild', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = withUnlistedChunk(true);

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, REBUILD)).not.toThrow();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("'@nf-internal/chunk-X' will not resolve (imported by 'a.js')")
      );
    });

    it('names strictImports only on the unresolved import in a strict full build', () => {
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = withUnlistedChunk(true);
      fs.writeFileSync(
        path.join(fedOptions.workspaceRoot, 'dist', 'a.js'),
        `import "@nf-internal/chunk-X"; import "@angular/common/http";`
      );

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
        /^1 bare import\(s\) cannot be resolved from remoteEntry.json \(features\.strictImports; set it to false to only warn\) and 1 chunk\(s\) not listed in remoteEntry.json\. See the errors above\.$/
      );
    });

    // W10: watch mode keeps running; the chunk takes part in the suppression key like any other
    // specifier, so an unchanged one is only noted.
    it('warns on a rebuild, is noted when unchanged, and fails the next full build', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = withUnlistedChunk(false);

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, REBUILD)).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'@nf-internal/chunk-X'"));

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, REBUILD)).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(notice).toHaveBeenCalledWith('1 finding(s) unchanged since the last build.');

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
        /1 chunk\(s\)/
      );
    });

    // Control: the rule is about chunks only; an ordinary miss still needs strictImports to fail.
    it('fails on the chunk alone when an ordinary unresolved import sits next to it', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = withUnlistedChunk(false);
      fs.writeFileSync(
        path.join(fedOptions.workspaceRoot, 'dist', 'a.js'),
        `import "@nf-internal/chunk-X"; import "@angular/common/http";`
      );

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
        /^1 chunk\(s\) not listed in remoteEntry.json\. /
      );
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'@angular/common/http'"));
      expect(error).toHaveBeenCalledTimes(1);
    });
  });

  describe('on a rebuild', () => {
    const quiet = () => {
      const spy = (level: 'warn' | 'notice' | 'info') =>
        vi.spyOn(logger, level).mockImplementation(() => undefined);
      return { warn: spy('warn'), notice: spy('notice'), info: spy('info') };
    };
    const writeDist = (root: string, file: string, code: string) =>
      fs.writeFileSync(path.join(root, 'dist', file), code);

    it('only notes findings that did not change', () => {
      const { warn, notice } = quiet();
      const { config, fedOptions, fedInfo, files } = setup(false);

      validateBareImports(config, fedOptions, fedInfo, files, FULL);
      validateBareImports(config, fedOptions, fedInfo, files, REBUILD);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(notice).toHaveBeenCalledWith('1 finding(s) unchanged since the last build.');
    });

    // Chunks are named after their content, so an edit renames the importer.
    it('does not repeat a warning because its importer was renamed', () => {
      const { warn } = quiet();
      const { config, fedOptions, fedInfo, files } = setup(false);
      writeDist(fedOptions.workspaceRoot, 'chunk-B.js', `import "@angular/common/http";`);

      validateBareImports(config, fedOptions, fedInfo, files, FULL);
      validateBareImports(config, fedOptions, fedInfo, browser('chunk-B.js'), REBUILD);

      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('reports every finding again once one changes', () => {
      const { warn } = quiet();
      const { config, fedOptions, fedInfo, files } = setup(false);

      validateBareImports(config, fedOptions, fedInfo, files, FULL);
      writeDist(
        fedOptions.workspaceRoot,
        'a.js',
        `import "@angular/common/http"; import "lodash";`
      );
      validateBareImports(config, fedOptions, fedInfo, files, REBUILD);

      expect(warn).toHaveBeenCalledTimes(3);
    });

    it('says when the findings are resolved, and warns again when one comes back', () => {
      const { warn, info } = quiet();
      const { config, fedOptions, fedInfo, files } = setup(false);

      validateBareImports(config, fedOptions, fedInfo, files, FULL);
      writeDist(fedOptions.workspaceRoot, 'a.js', `export {};`);
      validateBareImports(config, fedOptions, fedInfo, files, REBUILD);
      expect(info).toHaveBeenCalledWith('All bare imports resolve.');

      writeDist(fedOptions.workspaceRoot, 'a.js', `import "@angular/common/http";`);
      validateBareImports(config, fedOptions, fedInfo, files, REBUILD);
      expect(warn).toHaveBeenCalledTimes(2);
    });

    // An unscanned file has no specifier, so the key is empty, yet not everything resolves.
    it('does not say everything resolves when only a file it could not scan is left', () => {
      const { warn, info } = quiet();
      const { config, fedOptions, fedInfo, files } = setup(false);

      validateBareImports(config, fedOptions, fedInfo, files, FULL);
      writeDist(fedOptions.workspaceRoot, 'a.js', 'import "x"; )');
      validateBareImports(config, fedOptions, fedInfo, files, REBUILD);

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not scan 'a.js'"));
      expect(info).not.toHaveBeenCalledWith('All bare imports resolve.');
    });

    it('still reports in full on a full build', () => {
      const { warn } = quiet();
      const { config, fedOptions, fedInfo, files } = setup(false);

      validateBareImports(config, fedOptions, fedInfo, files, FULL);
      validateBareImports(config, fedOptions, fedInfo, files, FULL);

      expect(warn).toHaveBeenCalledTimes(2);
    });

    // strictImports applies to full builds only: a strict rebuild after a failed full build does
    // not throw, so watch mode keeps running, and its finding is unchanged, so it is only noted.
    it('fails a strict full build; a strict rebuild does not throw and notes the unchanged finding', () => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const notice = vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
      const { config, fedOptions, fedInfo, files } = setup(true);

      expect(() => validateBareImports(config, fedOptions, fedInfo, files, FULL)).toThrow(
        /strictImports/
      );
      expect(() => validateBareImports(config, fedOptions, fedInfo, files, REBUILD)).not.toThrow();
      expect(error).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
      expect(notice).toHaveBeenCalledWith('1 finding(s) unchanged since the last build.');
    });

    // Without the cache passed through, every spec above passes and nothing is remembered.
    it('does not read an unchanged file again', () => {
      quiet();
      const { config, fedOptions, fedInfo, files } = setup(false);
      // setup() just wrote the file; a stamp is only kept once it is older than a clock tick.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 5000);
      validateBareImports(config, fedOptions, fedInfo, files, FULL);
      const readText = vi.spyOn(nodeIo, 'readText');

      validateBareImports(config, fedOptions, fedInfo, files, REBUILD);

      expect(readText).not.toHaveBeenCalled();
    });

    it('keeps the reported findings per federation cache', () => {
      const { warn } = quiet();
      const first = setup(false);
      const second = setup(false);

      validateBareImports(first.config, first.fedOptions, first.fedInfo, first.files, REBUILD);
      validateBareImports(second.config, second.fedOptions, second.fedInfo, second.files, REBUILD);

      expect(warn).toHaveBeenCalledTimes(2);
    });
  });
});
