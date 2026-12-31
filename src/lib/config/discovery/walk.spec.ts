import { afterEach, describe, expect, it, vi } from 'vitest';
import { walk, type WalkDeps, type WalkInput } from './walk.js';
import { clustered } from '../__test-helpers__/shared-packages.js';
import { createMemoryIo, type MemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import { logger } from '../../utils/logger.js';
import * as path from 'path';
import {
  cannedAnalyzer,
  packagesOnly,
  sheriffTable,
  type SheriffFile,
} from '../__test-helpers__/canned-analyzer.js';
import { standInAnalyzer } from '../__test-helpers__/stand-in-analyzer.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { WalkedEdge } from './walk-imports.js';
import { TWO_KEY_ORDERS } from '../__test-helpers__/two-keys.js';
import { mappingEntryOf, mappingTable } from '../select-mappings.js';
import type { MappingPackageConfig } from '../../domain/config/federation-config.contract.js';

// The table normalize builds, with each key a package of its own.
const mappingsOf = (table: Record<string, string>) => ({
  sharedMappings: table,
  mappingPackages: Object.fromEntries(
    Object.entries(table).map(([key, file]) => [key, { entries: { [key]: file } }])
  ),
});

// Run facts first, then the config with its declared packages; nothing shared or published
// unless a row passes it.
const walkWith =
  (
    deps: WalkDeps,
    workspaceRoot: string,
    entryPoints: readonly string[],
    externals: readonly string[]
  ) =>
  (
    config: Pick<WalkInput, 'exposes' | 'sharedMappings'> & {
      platform?: WalkInput['platform'];
      mappingPackages: Record<string, MappingPackageConfig>;
      shared?: WalkInput['shared'];
    },
    publish: (reached: Record<string, string>) => Record<string, string> = () => ({})
  ) =>
    walk(
      deps,
      {
        shared: {},
        platform: 'browser',
        ...config,
        workspaceRoot,
        entryPoints,
        externals,
        lookup: mappingEntryOf(config.mappingPackages),
      },
      publish
    );

// The workspace scan a row cans: workspace-relative file -> what it imports.
type ProjectData = Record<string, SheriffFile>;

const analyzerOver = (io: FileReaderPort, root: string, projectData: ProjectData) =>
  cannedAnalyzer(packagesOnly(standInAnalyzer(io)), sheriffTable(root, projectData));

describe('walk', () => {
  // Build deps backed by memory-io: `projectData` is the canned workspace scan, and `node_modules`
  // holds package.json + entry files so the package scan runs fs-free. Every scanned file also
  // exists under `root`, because entry points are resolved on disk before the walk starts.
  function makeDeps(
    projectData: ProjectData,
    files: Record<string, string> = {},
    root = '/ws'
  ): WalkDeps {
    const io = createMemoryIo();
    io.setFile('/ws/package.json', JSON.stringify({ name: 'app' }));
    // The files the canned scan resolves to exist too, as a mapped specifier resolves on disk.
    for (const [p, info] of Object.entries(projectData)) {
      for (const file of [p, ...(info.imports ?? [])]) {
        if (!io.exists(path.resolve(root, file))) io.setFile(path.resolve(root, file), '');
      }
    }
    for (const [p, content] of Object.entries(files)) io.setFile(p, content);
    return {
      io,
      repo: createPackageJsonRepository(io),
      analyzer: analyzerOver(io, root, projectData),
    };
  }

  it('collects external libraries and unresolved imports as used dependencies', () => {
    const deps = makeDeps({
      'src/comp.ts': {
        imports: [],
        externalLibraries: ['rxjs'],
        unresolvedImports: ['@angular/core'],
      },
    } as unknown as ProjectData);

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
    });

    expect(used.reached).toContain('rxjs');
    expect(used.reached).toContain('@angular/core');
  });

  // `buffer/` asks for the npm package instead of Node's own module (readable-stream, tr46).
  it('drops a slash at the end of a bare name, in the app and in a package', () => {
    const deps = makeDeps(
      {
        'src/main.ts': { externalLibraries: ['dep/', '@scope/pkg/', 'pkg/sub/', 'node:fs/'] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/dep/package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }),
        '/ws/node_modules/dep/index.js': "require('buffer/'); require('./'); require('../');",
      }
    );

    const used = walkWith(deps, '/ws', ['src/main.ts'], [])(mappingsOf({}));

    expect([...used.reached].sort()).toEqual(['@scope/pkg', 'buffer', 'dep', 'node:fs', 'pkg/sub']);
    expect(used.importers.get('dep')).toBe('src/main.ts');
  });

  // Under node_modules, as makeDeps reads the imports of no other file.
  it.each([
    ['in full', '/ws/node_modules/vendor/sdk.js', '/ws/node_modules/vendor/sdk.js'],
    ['without its extension', '/ws/node_modules/vendor/sdk', '/ws/node_modules/vendor/sdk.js'],
    ['as a folder', '/ws/node_modules/vendor/sdk', '/ws/node_modules/vendor/sdk/index.js'],
  ])('reaches what only a custom entry imports, its file given %s', (_, file, onDisk) => {
    const deps = makeDeps(
      { 'src/comp.ts': { externalLibraries: ['sdk'] } } as unknown as ProjectData,
      { [onDisk]: "import { state } from 'dep';" }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: clustered({
        sdk: {
          singleton: true,
          strictVersion: false,
          requiredVersion: '~1.0.0',
          version: '1.0.0',
          custom: { file, esm: true },
        },
      }),
    });

    expect([...used.reached].sort()).toEqual(['dep', 'sdk']);
  });

  // D49: a root is a file published unreached; what it imports is reached, it is not.
  it('walks what publish names without marking it reached', () => {
    const deps = makeDeps({
      'libs/ui/index.ts': {
        imports: ['libs/data/index.ts'],
        rawImports: { 'libs/data/index.ts': ['@org/data'] },
        externalLibraries: ['rxjs'],
      },
      'libs/data/index.ts': {},
    } as unknown as ProjectData);
    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )(
      mappingsOf({ '@org/ui': '/ws/libs/ui/index.ts', '@org/data': '/ws/libs/data/index.ts' }),
      reached => ({
        '@org/ui': '/ws/libs/ui/index.ts',
        ...reached,
      })
    );

    expect(used.mappings).toEqual({ '@org/data': '/ws/libs/data/index.ts' });
    expect([...used.reached]).toEqual(['rxjs']);
  });

  // Each round walks only what the last one published; the package scan runs once, at the end.
  it('reads each file once across rounds, packages included', () => {
    const deps = makeDeps(
      {
        'libs/ui/index.ts': {
          imports: ['libs/x/index.ts'],
          rawImports: { 'libs/x/index.ts': ['@org/x'] },
          externalLibraries: ['pkg-a', 'pkg-a/sub'],
        },
        'libs/x/index.ts': {},
        'libs/data/index.ts': { externalLibraries: ['pkg-b'] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/pkg-a/package.json': JSON.stringify({
          name: 'pkg-a',
          version: '1.0.0',
          exports: { '.': './index.js', './sub': './sub.js' },
        }),
        // Two entry points over one inner file.
        '/ws/node_modules/pkg-a/index.js': "import './inner.js';",
        '/ws/node_modules/pkg-a/sub.js': "import './inner.js';",
        '/ws/node_modules/pkg-a/inner.js': '',
        '/ws/node_modules/pkg-b/package.json': JSON.stringify({ name: 'pkg-b', version: '1.0.0' }),
        '/ws/node_modules/pkg-b/index.js': '',
      }
    );
    const imports = vi.spyOn(deps.analyzer, 'imports');
    const table = {
      '@org/ui': '/ws/libs/ui/index.ts',
      '@org/x': '/ws/libs/x/index.ts',
      '@org/data': '/ws/libs/data/index.ts',
    };
    // Round 1 walks ui, which reaches x and pkg-a; round 2 walks data, which x being reached
    // publishes, and data alone reaches pkg-b.
    const publish = (reached: Record<string, string>) => ({
      '@org/ui': table['@org/ui'],
      ...('@org/x' in reached && { '@org/data': table['@org/data'] }),
    });

    const used = walkWith(deps, '/ws', [], [])(mappingsOf(table), publish);

    const reads = imports.mock.calls.map(([file]) => path.relative('/ws', file));
    expect([...used.reached].sort()).toEqual(['pkg-a', 'pkg-a/sub', 'pkg-b']);
    expect(reads.sort()).toEqual([
      'libs/data/index.ts',
      'libs/ui/index.ts',
      'libs/x/index.ts',
      'node_modules/pkg-a/index.js',
      'node_modules/pkg-a/inner.js',
      'node_modules/pkg-a/sub.js',
      'node_modules/pkg-b/index.js',
    ]);
  });

  it('discovers transient peer deps through the injected repo + io', () => {
    const deps = makeDeps(
      {
        'src/comp.ts': { imports: [], externalLibraries: ['pkg-a'], unresolvedImports: [] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/pkg-a/package.json': JSON.stringify({
          name: 'pkg-a',
          version: '1.0.0',
          main: 'index.js',
        }),
        '/ws/node_modules/pkg-a/index.js': "import 'pkg-b';",
      }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
    });

    expect(used.reached).toContain('pkg-a');
    expect(used.reached).toContain('pkg-b');
  });

  it('records the first file or package folder that imports each package', () => {
    const deps = makeDeps(
      {
        'src/comp.ts': { imports: [], externalLibraries: ['pkg-a'], unresolvedImports: [] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/pkg-a/package.json': JSON.stringify({
          name: 'pkg-a',
          version: '1.0.0',
          main: 'index.js',
        }),
        '/ws/node_modules/pkg-a/index.js': "import 'pkg-b';",
      }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
    });

    expect(Object.fromEntries(used.importers ?? [])).toEqual({
      'pkg-a': 'src/comp.ts',
      'pkg-b': 'node_modules/pkg-a',
    });
  });

  // Every listed entry of a reached prune: false package is published, so its imports are reached.
  it.each([
    [true, ['pkg-a']],
    [false, ['pkg-a', 'pkg-b']],
  ])('walks the unreached entries of a reached package when prune is %s', (prune, reached) => {
    const deps = makeDeps(
      {
        'src/comp.ts': { imports: [], externalLibraries: ['pkg-a'], unresolvedImports: [] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/pkg-a/package.json': JSON.stringify({
          name: 'pkg-a',
          version: '1.0.0',
          exports: { '.': './index.js', './extra': './extra.js' },
        }),
        '/ws/node_modules/pkg-a/index.js': '',
        '/ws/node_modules/pkg-a/extra.js': "import 'pkg-b';",
      }
    );
    const packageJson = '/ws/node_modules/pkg-a/package.json';

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: clustered({
        'pkg-a': {
          packageJson,
          secondaries: { prune, include: [], exclude: [] },
        },
        'pkg-a/extra': { packageJson },
      }),
    });

    expect([...used.reached].sort()).toEqual(reached);
  });

  // An included entry is walked, but is not reached itself: else `prune: false` would count its
  // package as reached and publish every listed entry of a package the app never imports.
  it.each([
    [[], ['pkg-c']],
    [['pkg-a'], ['pkg-a', 'pkg-b', 'pkg-c']],
  ])(
    'walks an included entry without reaching its package (app imports %j)',
    (imported, reached) => {
      const deps = makeDeps(
        {
          'src/comp.ts': { imports: [], externalLibraries: imported, unresolvedImports: [] },
        } as unknown as ProjectData,
        {
          '/ws/node_modules/pkg-a/package.json': JSON.stringify({
            name: 'pkg-a',
            version: '1.0.0',
            exports: { '.': './index.js', './extra': './extra.js', './ajax': './ajax.js' },
          }),
          '/ws/node_modules/pkg-a/index.js': '',
          '/ws/node_modules/pkg-a/extra.js': "import 'pkg-b';",
          '/ws/node_modules/pkg-a/ajax.js': "import 'pkg-c';",
        }
      );
      const packageJson = '/ws/node_modules/pkg-a/package.json';

      const used = walkWith(
        deps,
        '/ws',
        [],
        []
      )({
        exposes: { './Comp': { file: 'src/comp.ts' } },
        ...mappingsOf({}),
        shared: clustered({
          'pkg-a': {
            packageJson,
            secondaries: { prune: false, include: ['ajax'], exclude: [] },
          },
          'pkg-a/extra': { packageJson },
          'pkg-a/ajax': { packageJson },
        }),
      });

      expect([...used.reached].sort()).toEqual(reached);
    }
  );

  // exclude: ['.'] leaves the record no main entry, yet an unlisted subpath still opens at the
  // package.json normalize recorded: Node resolution from src/ never finds this folder.
  it('opens an unlisted subpath at its package record when the main entry is excluded', () => {
    const deps = makeDeps(
      {
        'src/comp.ts': {
          imports: [],
          externalLibraries: ['vendor-ui/button'],
          unresolvedImports: [],
        },
      } as unknown as ProjectData,
      {
        '/ws/vendor/node_modules/vendor-ui/package.json': JSON.stringify({
          name: 'vendor-ui',
          version: '1.0.0',
          exports: { '.': './index.js', './*': './*.js' },
        }),
        '/ws/vendor/node_modules/vendor-ui/index.js': '',
        '/ws/vendor/node_modules/vendor-ui/button.js': "import 'pkg-b';",
      }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: {
        'vendor-ui': {
          singleton: true,
          strictVersion: true,
          requiredVersion: '^1.0.0',
          build: 'package',
          packageJson: '/ws/vendor/node_modules/vendor-ui/package.json',
          secondaries: { prune: true, include: [], exclude: ['.'] },
          entryPoints: {},
        },
      },
    });

    expect([...used.reached].sort()).toEqual(['pkg-b', 'vendor-ui/button']);
  });

  // `shared` is a plain object: a bare import named like an Object.prototype member is no package.
  it('walks past a bare import named constructor or toString', () => {
    const deps = makeDeps({
      'src/comp.ts': {
        imports: [],
        externalLibraries: ['constructor', 'toString'],
        unresolvedImports: [],
      },
    } as unknown as ProjectData);

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: clustered({ rxjs: {} }),
    });

    expect([...used.reached].sort()).toEqual(['constructor', 'toString']);
  });

  // The external itself stays reached: the bundler leaves it bare and the check skips it.
  it.each([['pkg-a'], ['pkg-*'], ['@other/*', 'pkg-b'], ['pkg', 'pkg-b']])(
    'D41: walks into pkg-a only when no external matches it (externals: %s)',
    (external, ...reached) => {
      const deps = makeDeps(
        {
          'src/comp.ts': { imports: [], externalLibraries: ['pkg-a'], unresolvedImports: [] },
        } as unknown as ProjectData,
        {
          '/ws/node_modules/pkg-a/package.json': JSON.stringify({
            name: 'pkg-a',
            version: '1.0.0',
            main: 'index.js',
          }),
          '/ws/node_modules/pkg-a/index.js': "import 'pkg-b';",
        }
      );

      const used = walkWith(
        deps,
        '/ws',
        [],
        [external]
      )({
        exposes: { './Comp': { file: 'src/comp.ts' } },
        ...mappingsOf({}),
      });

      expect([...used.reached]).toEqual(['pkg-a', ...reached]);
    }
  );

  // `@org/shell-sdk` is a `paths` alias into the workspace; only its source imports `only-sdk` and
  // the mapping `@org/auth`. As an external it stays reached, and nothing behind it is.
  it.each([
    [[], ['only-sdk'], { '@org/auth': '/ws/libs/auth/index.ts' }],
    [['@org/shell-sdk'], ['@org/shell-sdk'], {}],
  ])(
    'D41: walks into an aliased workspace lib only when no external matches it (externals: %j)',
    (externals, external, internal) => {
      const deps = makeDeps({
        'src/main.ts': {
          imports: ['libs/shell-sdk/index.ts'],
          rawImports: { 'libs/shell-sdk/index.ts': ['@org/shell-sdk'] },
        },
        'libs/shell-sdk/index.ts': {
          imports: ['libs/auth/index.ts'],
          rawImports: { 'libs/auth/index.ts': ['@org/auth'] },
          externalLibraries: ['only-sdk'],
        },
        'libs/auth/index.ts': {},
      });

      const used = walkWith(
        deps,
        '/ws',
        ['src/main.ts'],
        externals
      )({ ...mappingsOf({ '@org/auth': '/ws/libs/auth/index.ts' }) });

      expect([...used.reached]).toEqual(external);
      expect(used.mappings).toEqual(internal);
    }
  );

  // A pattern such as `*` or `*.js` also matches a relative specifier, which is never an external:
  // the walk still follows the edge to `src/local.ts`.
  it.each([
    [['*'], ['@org/auth', 'only-local'], {}],
    [['*.js'], ['only-local'], { '@org/auth': '/ws/libs/auth/index.ts' }],
  ])(
    'follows a relative import an external pattern matches (externals: %j)',
    (externals, external, internal) => {
      const deps = makeDeps({
        'src/main.ts': {
          imports: ['src/local.ts'],
          rawImports: { 'src/local.ts': ['./local.js'] },
        },
        'src/local.ts': {
          imports: ['libs/auth/index.ts'],
          rawImports: { 'libs/auth/index.ts': ['@org/auth'] },
          externalLibraries: ['only-local'],
        },
        'libs/auth/index.ts': {},
      });

      const used = walkWith(
        deps,
        '/ws',
        ['src/main.ts'],
        externals
      )({ ...mappingsOf({ '@org/auth': '/ws/libs/auth/index.ts' }) });

      expect([...used.reached]).toEqual(external);
      expect(used.mappings).toEqual(internal);
    }
  );

  // Every package, shared or not, is scanned through the exports condition of the config's
  // platform.
  const SHARED_PKG = { pkg: { packageJson: '/ws/node_modules/pkg/package.json' } };
  it.each([
    ['a shared package', 'browser' as const, SHARED_PKG, 'browser-only', 'node-only'],
    ['a shared package', 'node' as const, SHARED_PKG, 'node-only', 'browser-only'],
    ['a package that is not shared', 'browser' as const, {}, 'browser-only', 'node-only'],
    ['a package that is not shared', 'node' as const, {}, 'node-only', 'browser-only'],
  ])('scans %s in a %s config through its condition', (_, platform, shared, kept, missed) => {
    const deps = makeDeps(
      {
        'src/comp.ts': { imports: [], externalLibraries: ['pkg'], unresolvedImports: [] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/pkg/package.json': JSON.stringify({
          name: 'pkg',
          version: '1.0.0',
          exports: { '.': { node: './server.js', browser: './client.js' } },
        }),
        '/ws/node_modules/pkg/server.js': "import 'node-only';",
        '/ws/node_modules/pkg/client.js': "import 'browser-only';",
      }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: clustered(shared),
      platform,
    });

    expect(used.reached).toContain(kept);
    expect(used.reached).not.toContain(missed);
  });

  it("scans a transitive dependency that is not shared through a node config's node condition", () => {
    const deps = makeDeps(
      {
        'src/comp.ts': { imports: [], externalLibraries: ['srv'], unresolvedImports: [] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/srv/package.json': JSON.stringify({
          name: 'srv',
          version: '1.0.0',
          exports: './index.js',
        }),
        '/ws/node_modules/srv/index.js': "import 'pkg';",
        '/ws/node_modules/pkg/package.json': JSON.stringify({
          name: 'pkg',
          version: '1.0.0',
          exports: { '.': { node: './server.js', browser: './client.js' } },
        }),
        '/ws/node_modules/pkg/server.js': "import 'node-only';",
        '/ws/node_modules/pkg/client.js': "import 'browser-only';",
      }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: clustered({
        srv: { packageJson: '/ws/node_modules/srv/package.json' },
      }),
      platform: 'node',
    });

    expect(used.reached).toContain('node-only');
    expect(used.reached).not.toContain('browser-only');
  });

  // A secondary that is not a key of its own opens at its package's recorded package.json.
  it("scans a secondary that is not a key of shared through the config's platform", () => {
    const deps = makeDeps(
      {
        'src/comp.ts': { imports: [], externalLibraries: ['pkg/sub'], unresolvedImports: [] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/pkg/package.json': JSON.stringify({
          name: 'pkg',
          version: '1.0.0',
          exports: { './sub': { node: './server.js', browser: './client.js' } },
        }),
        '/ws/node_modules/pkg/server.js': "import 'node-only';",
        '/ws/node_modules/pkg/client.js': "import 'browser-only';",
      }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: clustered({
        pkg: { packageJson: '/ws/node_modules/pkg/package.json' },
      }),
      platform: 'node',
    });

    expect(used.reached).toContain('node-only');
    expect(used.reached).not.toContain('browser-only');
  });

  it('skips a package whose exports blocks the entry point, without a warning', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const deps = makeDeps(
      {
        'src/comp.ts': { imports: [], externalLibraries: ['pkg/internal'], unresolvedImports: [] },
      } as unknown as ProjectData,
      {
        '/ws/node_modules/pkg/package.json': JSON.stringify({
          name: 'pkg',
          version: '1.0.0',
          exports: { '.': './index.js', './internal': null },
        }),
        '/ws/node_modules/pkg/internal/package.json': '{"main":"./index.js"}',
        '/ws/node_modules/pkg/internal/index.js': "import 'leaked';",
      }
    );

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
      shared: {},
    });

    expect(used.reached).toContain('pkg/internal');
    expect(used.reached).not.toContain('leaked');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // Packages reached through another package's entry closure. Each row builds its own io and
  // repository: the repository caches lookups, so a shared one would leak layouts between rows.
  describe('transitive packages', () => {
    // Two install layouts: hoisted (everything flat under the root node_modules) and isolated
    // (real dirs under node_modules/.pnpm, symlinked into the node_modules of whoever declares
    // them).
    function setPackage(io: MemoryIo, dir: string, imports: string[], version = '1.0.0'): void {
      io.setFile(
        `${dir}/package.json`,
        JSON.stringify({ name: path.basename(dir), version, main: 'index.js' })
      );
      io.setFile(`${dir}/index.js`, imports.map(i => `import '${i}';`).join('\n'));
    }

    const store = (name: string, version = '1.0.0') =>
      `/ws/node_modules/.pnpm/${name}@${version}/node_modules/${name}`;

    // Isolated install: `owner` sees `name` only through its own node_modules link.
    function link(io: MemoryIo, ownerNodeModules: string, name: string, version = '1.0.0'): void {
      io.setSymlink(`${ownerNodeModules}/${name}`, store(name, version));
    }

    // node_modules folder that sits next to a package inside the store, as the isolated layout
    // puts each package's own dependencies.
    const storeDeps = (name: string, version = '1.0.0') =>
      `/ws/node_modules/.pnpm/${name}@${version}/node_modules`;

    // The app's code imports `a` only. A shared package opens at the root's install, which is
    // where normalize records it for a package the root declares.
    function scan(io: MemoryIo, shared: string[] = []): string[] {
      io.setFile('/ws/package.json', JSON.stringify({ name: 'app' }));
      io.setFile('/ws/src/main.ts', '');
      const projectData = {
        'src/main.ts': { imports: [], externalLibraries: ['a'], unresolvedImports: [] },
      } as unknown as ProjectData;
      const deps: WalkDeps = {
        io,
        repo: createPackageJsonRepository(io),
        analyzer: analyzerOver(io, '/ws', projectData),
      };
      const used = walkWith(
        deps,
        '/ws',
        ['src/main.ts'],
        []
      )({
        ...mappingsOf({}),
        shared: clustered(
          Object.fromEntries(
            shared.map(name => [name, { packageJson: `/ws/node_modules/${name}/package.json` }])
          )
        ),
      });
      return [...used.reached].sort();
    }

    it('reports what a dependency of a dependency imports (hoisted)', () => {
      const io = createMemoryIo();
      setPackage(io, '/ws/node_modules/a', ['b']);
      setPackage(io, '/ws/node_modules/b', ['c']);
      setPackage(io, '/ws/node_modules/c', ['d']);

      expect(scan(io)).toEqual(['a', 'b', 'c', 'd']);
    });

    // D64: a private workspace library or a link may have no version; its imports still count.
    it('reports what a package without a version imports', () => {
      const io = createMemoryIo();
      io.setFile(
        '/ws/node_modules/a/package.json',
        JSON.stringify({ name: 'a', main: 'index.js' })
      );
      io.setFile('/ws/node_modules/a/index.js', "import 'b';");
      setPackage(io, '/ws/node_modules/b', []);

      expect(scan(io)).toEqual(['a', 'b']);
    });

    // The app declares `a` and `c`; `b` is only `a`'s dependency, so it is not reachable from
    // the workspace root.
    it('reports what a dependency of a dependency imports (isolated)', () => {
      const io = createMemoryIo();
      setPackage(io, store('a'), ['b']);
      setPackage(io, store('b'), ['c']);
      setPackage(io, store('c'), ['d']);
      setPackage(io, store('d'), []);
      link(io, '/ws/node_modules', 'a');
      link(io, '/ws/node_modules', 'c');
      link(io, storeDeps('a'), 'b');
      link(io, storeDeps('b'), 'c');
      link(io, storeDeps('c'), 'd');

      expect(scan(io)).toEqual(['a', 'b', 'c', 'd']);
    });

    // `a` and `b` each depend on their own install of `c`, and the two versions import different
    // packages.
    it('scans each install of a package that is installed twice', () => {
      const io = createMemoryIo();
      setPackage(io, store('a'), ['b', 'c']);
      setPackage(io, store('b'), ['c']);
      setPackage(io, store('c', '1.0.0'), ['x'], '1.0.0');
      setPackage(io, store('c', '2.0.0'), ['y'], '2.0.0');
      link(io, '/ws/node_modules', 'a');
      link(io, storeDeps('a'), 'b');
      link(io, storeDeps('a'), 'c', '1.0.0');
      link(io, storeDeps('b'), 'c', '2.0.0');

      expect(scan(io)).toEqual(['a', 'b', 'c', 'x', 'y']);
    });

    // `a` and `b` each link the same install of `c`: two paths, one real file, one scan.
    it('scans an install reached through two symlinks once', () => {
      const io = createMemoryIo();
      setPackage(io, store('a'), ['b', 'c']);
      setPackage(io, store('b'), ['c']);
      setPackage(io, store('c'), ['x']);
      link(io, '/ws/node_modules', 'a');
      link(io, storeDeps('a'), 'b');
      link(io, storeDeps('a'), 'c');
      link(io, storeDeps('b'), 'c');
      const readText = vi.spyOn(io, 'readText');

      expect(scan(io)).toEqual(['a', 'b', 'c', 'x']);
      const reads = readText.mock.calls.filter(([file]) => file.endsWith('/c/index.js'));
      expect(reads).toHaveLength(1);
    });

    // A linked checkout outside the workspace has no node_modules path back to the root, so the
    // phantom dependency it imports is found only by looking from the workspace root.
    it('scans a phantom dependency of a linked package from the workspace root', () => {
      const io = createMemoryIo();
      setPackage(io, '/dev/a', ['p']);
      io.setSymlink('/ws/node_modules/a', '/dev/a');
      setPackage(io, '/ws/node_modules/p', ['q']);

      expect(scan(io)).toEqual(['a', 'p', 'q']);
    });

    // The root has its own hoisted `c`, and `a` has its own `c` installed next to it. A shared `c`
    // is bundled once from its recorded package.json, so that copy is what `a` loads at runtime.
    it("scans the recorded install of a shared package, not the importer's", () => {
      const io = createMemoryIo();
      setPackage(io, store('a'), ['c']);
      setPackage(io, '/ws/node_modules/c', ['x'], '1.0.0');
      setPackage(io, store('c', '2.0.0'), ['y'], '2.0.0');
      link(io, '/ws/node_modules', 'a');
      link(io, storeDeps('a'), 'c', '2.0.0');

      expect(scan(io, ['c'])).toEqual(['a', 'c', 'x']);
    });

    // Same layout, but `c` is not shared: it is bundled into `a`'s importer, from `a`'s own install.
    it("scans the importer's own install of a package that is not shared", () => {
      const io = createMemoryIo();
      setPackage(io, store('a'), ['c']);
      setPackage(io, '/ws/node_modules/c', ['x'], '1.0.0');
      setPackage(io, store('c', '2.0.0'), ['y'], '2.0.0');
      link(io, '/ws/node_modules', 'a');
      link(io, storeDeps('a'), 'c', '2.0.0');

      expect(scan(io)).toEqual(['a', 'c', 'y']);
    });

    // `a`'s own `c` blocks its root entry, but a shared `c` is never looked up from `a`.
    it("scans the recorded install of a shared package the importer's install does not export", () => {
      const io = createMemoryIo();
      setPackage(io, store('a'), ['c']);
      setPackage(io, '/ws/node_modules/c', ['x'], '1.0.0');
      setPackage(io, store('c', '2.0.0'), ['y'], '2.0.0');
      io.setFile(
        `${store('c', '2.0.0')}/package.json`,
        JSON.stringify({ name: 'c', version: '2.0.0', exports: { '.': null } })
      );
      link(io, '/ws/node_modules', 'a');
      link(io, storeDeps('a'), 'c', '2.0.0');

      expect(scan(io, ['c'])).toEqual(['a', 'c', 'x']);
    });

    function reachedFrom(io: MemoryIo, files: string[]): string[] {
      const importsU = { imports: [], externalLibraries: ['u'], unresolvedImports: [] };
      const projectData = Object.fromEntries(
        files.map(file => [file, importsU])
      ) as unknown as ProjectData;
      for (const file of files) io.setFile(`/ws/${file}`, '');
      const deps: WalkDeps = {
        io,
        repo: createPackageJsonRepository(io),
        analyzer: analyzerOver(io, '/ws', projectData),
      };
      return [...walkWith(deps, '/ws', files, [])(mappingsOf({})).reached].sort();
    }

    // Both folders load the one shared bundle, whatever their own install is.
    describe('a shared package a workspace folder sees at another version', () => {
      const warningsFor = (
        io: MemoryIo,
        libImports = 'u',
        externals: string[] = [],
        u: { packageJson?: string; version?: string } = {}
      ) => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const edges = (name: string) => ({
          imports: [],
          externalLibraries: [name],
          unresolvedImports: [],
        });
        const projectData = {
          'apps/x/src/main.ts': edges('u'),
          'libs/y/src/index.ts': edges(libImports),
          'libs/y/src/deep/other.ts': edges(libImports),
        } as unknown as ProjectData;
        for (const file of Object.keys(projectData)) io.setFile(`/ws/${file}`, '');
        const deps: WalkDeps = {
          io,
          repo: createPackageJsonRepository(io),
          analyzer: analyzerOver(io, '/ws', projectData),
        };
        const packageJson = u.packageJson ?? deps.repo.findDepPackageJson('u', '/ws/apps/x')!;
        const version = u.version ?? deps.repo.readJson(packageJson)['version'];
        walkWith(
          deps,
          '/ws',
          Object.keys(projectData),
          externals
        )({ ...mappingsOf({}), shared: clustered({ u: { packageJson, version } }) });
        const messages = warn.mock.calls.map(([message]) => message);
        warn.mockRestore();
        return messages;
      };

      it('warns once, naming both versions and folders', () => {
        const io = createMemoryIo();
        setPackage(io, '/ws/node_modules/u', [], '2.5.0');
        setPackage(io, '/ws/apps/x/node_modules/u', [], '2.1.0');

        expect(warningsFor(io, 'u/sub')).toEqual([
          "'u' is shared at 2.1.0 from apps/x/node_modules/u, but other code in the build sees " +
            '2.5.0 in node_modules/u and gets 2.1.0 in the browser. Install one version for both.',
        ]);
      });

      it('warns for a workspace package linked into node_modules', () => {
        const io = createMemoryIo();
        setPackage(io, '/ws/node_modules/u', [], '2.1.0');
        setPackage(io, '/ws/libs/z', ['u']);
        setPackage(io, '/ws/libs/z/node_modules/u', [], '2.5.0');
        io.setSymlink('/ws/node_modules/z', '/ws/libs/z');

        expect(warningsFor(io, 'z')).toEqual([expect.stringContaining('libs/z/node_modules/u')]);
      });

      it('stays silent for a package placed outside node_modules', () => {
        const io = createMemoryIo();
        setPackage(io, '/ws/node_modules/u', [], '2.5.0');
        setPackage(io, '/ws/dist/u', [], '2.1.0');

        expect(warningsFor(io, 'u', [], { packageJson: '/ws/dist/u/package.json' })).toEqual([]);
      });

      it('compares and names the version the record publishes', () => {
        const io = createMemoryIo();
        setPackage(io, '/ws/node_modules/u', [], '2.5.0');
        setPackage(io, '/ws/apps/x/node_modules/u', [], '2.1.0');

        expect(warningsFor(io, 'u', [], { version: '2.5.0' })).toEqual([]);
        expect(warningsFor(io, 'u', [], { version: '2.3.0' })).toEqual([
          expect.stringMatching(/shared at 2\.3\.0 .* sees 2\.5\.0 .* gets 2\.3\.0 /),
        ]);
      });

      // The importer is a real path, so one install can be reached under two spellings.
      it('stays silent for one install behind a symlinked root, whatever version is published', () => {
        const io = createMemoryIo();
        setPackage(io, '/real/node_modules/u', [], '2.1.0');
        io.setSymlink('/ws', '/real');
        for (const file of [
          'apps/x/src/main.ts',
          'libs/y/src/index.ts',
          'libs/y/src/deep/other.ts',
        ])
          io.setFile(`/real/${file}`, '');

        expect(warningsFor(io, 'u', [], { version: '9.0.0' })).toEqual([]);
      });

      it.each(['', '{ "version": ', 'null', '{}'])(
        'stays silent and builds on an unreadable or versionless package.json: %j',
        content => {
          const io = createMemoryIo();
          setPackage(io, '/ws/node_modules/u', [], '2.1.0');
          io.setFile('/ws/libs/y/node_modules/u/package.json', content);

          expect(warningsFor(io)).toEqual([]);
        }
      );

      it('stays silent when hoisted, at one version, external or nested in a package', () => {
        const hoisted = createMemoryIo();
        setPackage(hoisted, '/ws/node_modules/u', [], '2.1.0');
        const same = createMemoryIo();
        setPackage(same, '/ws/node_modules/u', [], '2.1.0');
        setPackage(same, '/ws/apps/x/node_modules/u', [], '2.1.0');
        const external = createMemoryIo();
        setPackage(external, '/ws/node_modules/u', [], '2.5.0');
        setPackage(external, '/ws/apps/x/node_modules/u', [], '2.1.0');
        const nested = createMemoryIo();
        setPackage(nested, '/ws/node_modules/u', [], '2.1.0');
        setPackage(nested, '/ws/node_modules/p', ['u']);
        setPackage(nested, '/ws/node_modules/p/node_modules/u', [], '2.5.0');

        expect(warningsFor(hoisted)).toEqual([]);
        expect(warningsFor(same)).toEqual([]);
        expect(warningsFor(external, 'u', ['u'])).toEqual([]);
        expect(warningsFor(nested, 'p')).toEqual([]);
      });
    });

    // An app and a library each import their own install of an unshared `u`, which imports a
    // shared package.
    it('scans the install each importing workspace file sees', () => {
      const io = createMemoryIo();
      setPackage(io, '/ws/node_modules/u', []);
      setPackage(io, '/ws/apps/x/node_modules/u', ['s1']);
      setPackage(io, '/ws/libs/y/node_modules/u', ['s2']);

      expect(reachedFrom(io, ['apps/x/src/main.ts', 'libs/y/src/index.ts'])).toEqual([
        's1',
        's2',
        'u',
      ]);
    });

    it.each(['', 'null'])('warns and walks on past an unreadable package.json: %j', content => {
      const io = createMemoryIo();
      io.setFile('/ws/apps/x/node_modules/u/package.json', content);
      setPackage(io, '/ws/libs/y/node_modules/u', ['s2']);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const reached = reachedFrom(io, ['apps/x/src/main.ts', 'libs/y/src/index.ts']);

      expect(reached).toEqual(['s2', 'u']);
      expect(warn.mock.calls).toEqual([
        [expect.stringContaining('/ws/apps/x/node_modules/u/package.json')],
      ]);
      warn.mockRestore();
    });

    it('walks past a node_modules that does not hold the package', () => {
      const io = createMemoryIo();
      setPackage(io, '/ws/apps/node_modules/u', ['s1']);
      setPackage(io, '/ws/apps/x/node_modules/other', []);

      expect(reachedFrom(io, ['apps/x/src/main.ts'])).toEqual(['s1', 'u']);
    });

    it('looks a package up once for many folders under one node_modules', () => {
      const io = createMemoryIo();
      setPackage(io, '/ws/node_modules/u', []);
      const exists = vi.spyOn(io, 'exists');

      reachedFrom(
        io,
        Array.from({ length: 20 }, (_, i) => `apps/x/src/f${i}/index.ts`)
      );

      const lookups = exists.mock.calls.filter(([p]) => p.endsWith('node_modules/u/package.json'));
      expect(lookups.length).toBeLessThan(5);
    });

    // `c` is not shared and `a`'s own `c` blocks its root entry; the root's `c` is not what `a`
    // imports, so it is not scanned in its place.
    it("does not fall back to the workspace root when the importer's install is not exported", () => {
      const io = createMemoryIo();
      setPackage(io, store('a'), ['c']);
      setPackage(io, '/ws/node_modules/c', ['x'], '1.0.0');
      setPackage(io, store('c', '2.0.0'), ['y'], '2.0.0');
      io.setFile(
        `${store('c', '2.0.0')}/package.json`,
        JSON.stringify({ name: 'c', version: '2.0.0', exports: { '.': null } })
      );
      link(io, '/ws/node_modules', 'a');
      link(io, storeDeps('a'), 'c', '2.0.0');
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      expect(scan(io)).toEqual(['a', 'c']);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  it('resolves internal shared mappings from analyzed imports', () => {
    const deps = makeDeps({
      'src/comp.ts': {
        imports: ['libs/ui/button.ts'],
        externalLibraries: [],
        unresolvedImports: [],
      },
    } as unknown as ProjectData);

    const used = walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({ '@org/ui/*': '/ws/libs/ui/*' }),
    });

    expect(used.mappings).toEqual({ '@org/ui/button': '/ws/libs/ui/button.ts' });
  });

  // Matching by path alone picks the later key on the file; the import names which one it uses.
  it.each([
    ['@org/ui', { '@org/ui': '/ws/libs/ui/index.ts' }],
    ['@legacy/ui', { '@legacy/ui': '/ws/libs/ui/index.ts' }],
  ])('marks the key an import names when two keys share a file (%s)', (specifier, expected) => {
    const deps = makeDeps({
      'src/main.ts': {
        imports: ['libs/ui/index.ts'],
        rawImports: { 'libs/ui/index.ts': [specifier] },
        externalLibraries: [],
        unresolvedImports: [],
      },
    } as unknown as ProjectData);

    const used = walkWith(
      deps,
      '/ws',
      ['src/main.ts'],
      []
    )({
      ...mappingsOf({ '@org/ui': '/ws/libs/ui/index.ts', '@legacy/ui': '/ws/libs/ui/index.ts' }),
    });

    expect(used.mappings).toEqual(expected);
  });

  const mainImporting = (rawImports: Record<string, string[]>) =>
    makeDeps({
      'src/main.ts': {
        imports: Object.keys(rawImports),
        rawImports,
        externalLibraries: [],
        unresolvedImports: [],
      },
    } as unknown as ProjectData);

  // `package.json` names src/ui.js, so '@org/ui' and '@org/ui/src/ui' are one file.
  describe('a file imported by its path', () => {
    const FILE = 'libs/ui/src/ui.js';
    const file = path.join('/ws', FILE);
    const LONG = '@org/ui/src/ui';
    const manifest = { '/ws/libs/ui/package.json': JSON.stringify({ main: 'src/ui.js' }) };
    const names = (
      data: object,
      publish: Parameters<ReturnType<typeof walkWith>>[1] = reached => reached,
      mappings: Record<string, string> = { '@org/*': '/ws/libs/*' }
    ) => {
      const deps = makeDeps(data as ProjectData, { ...manifest, [file]: 'export {};' });
      const walked = walkWith(deps, '/ws', ['src/main.ts'], [])(mappingsOf(mappings), publish);
      return Object.keys(walked.mappings);
    };
    const importing = (...specifiers: string[]) => ({
      imports: [FILE],
      rawImports: { [FILE]: specifiers },
    });

    it.each([
      ['the name of the library', ['../libs/ui'], ['@org/ui']],
      ['the name it is imported by', ['../libs/ui', '@org/ui'], ['@org/ui']],
      ['a longer name it is imported by', ['../libs/ui', LONG], [LONG]],
      ['both names it is imported by', ['@org/ui', LONG, '../libs/ui'], ['@org/ui', LONG]],
    ])('has %s', (_, specifiers, expected) => {
      expect(names({ 'src/main.ts': importing(...specifiers) })).toEqual(expected);
    });

    it('has the name the config publishes', () => {
      const publish = (reached: object) => ({ [LONG]: file, ...reached });
      expect(names({ 'src/main.ts': importing('../libs/ui') }, publish)).toEqual([LONG]);
    });

    // '@legacy' publishes both its entries once one is reached.
    it.each([
      ['../libs/ui', '../libs/b'],
      ['../libs/b', '../libs/ui'],
    ])('has the name another import publishes, in any order: %s, %s', (...specifiers) => {
      const at: Record<string, string> = { '../libs/ui': FILE, '../libs/b': 'libs/b/index.ts' };
      const imports = specifiers.map(specifier => at[specifier]!);
      const rawImports = Object.fromEntries(specifiers.map(s => [at[s]!, [s]]));
      const legacy = {
        '@legacy/ui': file,
        '@legacy/b': path.join('/ws', 'libs/b/index.ts'),
      };
      const publish = (reached: object) =>
        '@legacy/b' in reached ? { ...reached, ...legacy } : { ...reached };
      const mappings = { '@legacy/b': '/ws/libs/b/index.ts', '@org/*': '/ws/libs/*' };
      const found = names({ 'src/main.ts': { imports, rawImports } }, publish, mappings);
      expect(found.sort()).toEqual(['@legacy/b', '@legacy/ui']);
    });

    it('has the name of a key on a folder that has no index file', () => {
      const data = { 'src/main.ts': importing('../libs/ui') };
      expect(names(data, undefined, { '@org/ui': '/ws/libs/ui' })).toEqual(['@org/ui']);
    });

    // Bundled in, as is any other file of a library that is imported by its path.
    it('has no name when that is no barrel', () => {
      const button = 'libs/ui/a.component.ts';
      const data = {
        'src/main.ts': { imports: [button], rawImports: { [button]: ['../libs/ui/a.component'] } },
      };
      expect(names(data)).toEqual([]);
    });

    it('does not blame the case of a path that a key with a suffix does not cover', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const x = 'libs/ui/src/lib/x.ts';
      const data = {
        'src/main.ts': { imports: [x], rawImports: { [x]: ['../libs/ui/src/lib/x'] } },
      };
      expect(names(data, undefined, { '@org/*': '/ws/libs/*/src/index.ts' })).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('has the name of a second key on the same path when the first excludes it', () => {
      const deps = makeDeps({ 'src/main.ts': importing('../libs/ui') } as unknown as ProjectData, {
        ...manifest,
        [file]: 'export {};',
      });
      const config = mappingsOf({ '@a/*': '/ws/libs/*', '@b/*': '/ws/libs/*' });
      const excluded = { ...config.mappingPackages['@a/*']!, secondaries: { exclude: ['@a/*'] } };
      const { mappings } = walkWith(
        deps,
        '/ws',
        ['src/main.ts'],
        []
      )(
        { ...config, mappingPackages: { ...config.mappingPackages, '@a/*': excluded } },
        reached => reached
      );
      expect(Object.keys(mappings)).toEqual(['@b/ui']);
    });

    it('has a name that can be published before one that cannot', () => {
      const button = 'libs/ui/a.component.ts';
      const data = {
        'src/main.ts': { imports: [button], rawImports: { [button]: ['../libs/ui/a.component'] } },
      };
      const mappings = { '@org/*': '/ws/libs/*', '@org/ui/a': `/ws/${button}` };
      expect(names(data, undefined, mappings)).toEqual(['@org/ui/a']);
    });

    it('has the name a later round finds', () => {
      const kit = { '@org/kit': path.join('/ws', 'libs/kit/index.ts') };
      const data = {
        'src/main.ts': importing('../libs/ui'),
        'libs/kit/index.ts': importing(LONG),
      };
      const publish = (reached: object) =>
        Object.keys(reached).length > 0 ? { ...reached, ...kit } : {};
      expect(names(data, publish)).toEqual([LONG]);
    });

    it.each([
      ['@org/*', '@org/ui/*'],
      ['@org/ui/*', '@org/*'],
    ])('has a name whatever the order of the keys: %s before %s', (...keys) => {
      const to: Record<string, string> = {
        '@org/*': '/ws/libs/*',
        '@org/ui/*': '/ws/libs/ui/src/*',
      };
      const deep = { imports: ['libs/ui/src/a.ts'], rawImports: { 'libs/ui/src/a.ts': ['./a'] } };
      const mappings = Object.fromEntries(keys.map(key => [key, to[key]!]));
      expect(names({ 'src/main.ts': deep }, undefined, mappings)).toEqual(['@org/ui/a']);
    });
  });

  // Nothing names a key, so the path match decides: of two keys on one file, the first.
  it('marks the first key on a file a relative import reaches', () => {
    const deps = mainImporting({ 'libs/ui/index.ts': ['../libs/ui'] });
    const used = walkWith(
      deps,
      '/ws',
      ['src/main.ts'],
      []
    )({
      ...mappingsOf({ '@org/ui': '/ws/libs/ui/index.ts', '@legacy/ui': '/ws/libs/ui/index.ts' }),
    });
    expect(used.mappings).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
  });

  // The import names '@org/ui', whose file is missing, so the analyzer's file is what is used.
  it('does not mark a key by name when its path names nothing and the import resolved elsewhere', () => {
    const deps = mainImporting({ 'libs/legacy/index.ts': ['@org/ui'] });
    const used = walkWith(
      deps,
      '/ws',
      ['src/main.ts'],
      []
    )({
      ...mappingsOf({
        '@org/ui': '/ws/libs/ui/index.ts',
        '@legacy/ui': '/ws/libs/legacy/index.ts',
      }),
    });
    expect(used.mappings).toEqual({ '@legacy/ui': '/ws/libs/legacy/index.ts' });
  });

  // The object wins over the analyzer: both edges named '@org/ui' resolve to its file, so the
  // file the analyzer gave the first is not reached.
  it('resolves every import of a mapped name from the object, whatever the analyzer says', () => {
    const deps = mainImporting({
      'libs/legacy/index.ts': ['@org/ui'],
      'libs/ui/index.ts': ['@org/ui'],
    });
    const used = walkWith(
      deps,
      '/ws',
      ['src/main.ts'],
      []
    )({
      ...mappingsOf({
        '@org/ui': '/ws/libs/ui/index.ts',
        '@legacy/ui': '/ws/libs/legacy/index.ts',
      }),
    });
    expect(used.mappings).toEqual({ '@org/ui': '/ws/libs/ui/index.ts' });
  });

  // D40: the import by specifier resolves through the key TypeScript picks; a relative import of
  // the other key's file must not overwrite it, in either walk order.
  describe.each(TWO_KEY_ORDERS)(
    'one specifier from two keys: %s',
    (_, { files, keys, specifier, resolves }) => {
      const other = files.find(f => f !== resolves)!;
      const bySpecifier = { [resolves]: [specifier] };
      const relative = { [other]: ['./' + path.basename(other)] };

      it.each([
        ['specifier first', { ...bySpecifier, ...relative }],
        ['relative first', { ...relative, ...bySpecifier }],
      ])('marks the file TypeScript resolves (%s)', (_order, rawImports) => {
        const deps = makeDeps({
          'src/main.ts': {
            imports: Object.keys(rawImports),
            rawImports,
            externalLibraries: [],
            unresolvedImports: [],
          },
        } as unknown as ProjectData);

        const used = walkWith(
          deps,
          '/ws',
          ['src/main.ts'],
          []
        )({
          ...mappingsOf(
            Object.fromEntries(
              Object.entries(keys).map(([key, target]) => [key, path.join('/ws', target)])
            )
          ),
        });

        expect(used.mappings[specifier]).toBe(path.join('/ws', resolves));
      });
    }
  );

  // A file reached by path counts for the name it maps to only when that name resolves to it, so
  // the table's key order does not matter.
  describe('a mapping reached by path', () => {
    const reachedByPath = (keys: Readonly<Record<string, string>>, file: string) =>
      walkWith(
        makeDeps({
          'src/main.ts': {
            imports: [file],
            rawImports: { [file]: ['./' + path.basename(file)] },
          },
        } as unknown as ProjectData),
        '/ws',
        ['src/main.ts'],
        []
      )(
        mappingsOf(
          Object.fromEntries(
            Object.entries(keys).map(([key, target]) => [key, path.join('/ws', target)])
          )
        )
      ).mappings;

    it('publishes a literal key whose file a catch-all listed first also covers', () => {
      expect(
        reachedByPath({ '@org/*': 'libs/*', '@org/ui': 'libs/ui/index.ts' }, 'libs/ui/index.ts')
      ).toEqual({ '@org/ui': path.join('/ws', 'libs/ui/index.ts') });
    });

    // D40: TypeScript never falls back to the weaker key, so its file is not that name.
    it.each(TWO_KEY_ORDERS)(
      'publishes nothing for the file only the weaker key names: %s',
      (_, { files, keys, resolves }) => {
        expect(
          reachedByPath(
            keys,
            files.find(f => f !== resolves)!
          )
        ).toEqual({});
      }
    );
  });

  // core#135: a mapping reachable only through another mapping's barrel must stay, as the surviving
  // barrel chunk still imports it by its specifier.
  describe('mapping-to-mapping references', () => {
    const sharedMappings = { '@internal/*': '/ws/libs/internal/src/*' };

    // The issue's fixture: the host imports @internal/kit, whose barrel republishes
    // @internal/kit/sub through its own alias. Nothing in app code names the sub entry point.
    // `kitRawImports` is the `rawImports` of the kit barrel: resolved file -> specifiers.
    function kitFixture(kitRawImports: Record<string, string[]>, kitExternals: string[] = []) {
      return makeDeps({
        'src/main.ts': {
          imports: ['libs/internal/src/kit/index.ts'],
          rawImports: { 'libs/internal/src/kit/index.ts': ['@internal/kit'] },
          externalLibraries: [],
          unresolvedImports: [],
        },
        'libs/internal/src/kit/index.ts': {
          imports: Object.keys(kitRawImports),
          rawImports: kitRawImports,
          externalLibraries: kitExternals,
          unresolvedImports: [],
        },
        'libs/internal/src/kit/kit.module.ts': {
          imports: [],
          externalLibraries: [],
          unresolvedImports: [],
        },
        'libs/internal/src/kit/sub/index.ts': {
          imports: ['libs/internal/src/kit/sub/widget.component.ts'],
          rawImports: { 'libs/internal/src/kit/sub/widget.component.ts': ['./widget.component'] },
          externalLibraries: [],
          unresolvedImports: [],
        },
        'libs/internal/src/kit/sub/widget.component.ts': {
          imports: [],
          externalLibraries: [],
          unresolvedImports: [],
        },
      } as unknown as ProjectData);
    }

    const run = (deps: WalkDeps) =>
      walkWith(deps, '/ws', ['src/main.ts'], [])({ ...mappingsOf(sharedMappings) });

    it('keeps a mapping that only another mapping imports by specifier', () => {
      const used = run(
        kitFixture({
          'libs/internal/src/kit/kit.module.ts': ['./kit.module'],
          'libs/internal/src/kit/sub/index.ts': ['@internal/kit/sub'],
        })
      );

      expect(used.mappings).toEqual({
        '@internal/kit': '/ws/libs/internal/src/kit/index.ts',
        '@internal/kit/sub': '/ws/libs/internal/src/kit/sub/index.ts',
      });
    });

    // A file may be imported in several spellings; one by specifier is enough.
    it('keeps a mapping imported both relatively and by specifier', () => {
      const used = run(
        kitFixture({ 'libs/internal/src/kit/sub/index.ts': ['./sub', '@internal/kit/sub'] })
      );

      expect(used.mappings['@internal/kit/sub']).toBe('/ws/libs/internal/src/kit/sub/index.ts');
    });

    // Relative imports are the lib's own implementation and are bundled into it. Counting them
    // would publish every internal file of a wildcard lib, including non-barrel specifiers such
    // as '@internal/kit/kit.module' that assertMappingNames rejects.
    it('does not publish files a mapping reaches through relative imports', () => {
      const used = run(
        kitFixture({
          'libs/internal/src/kit/kit.module.ts': ['./kit.module'],
          'libs/internal/src/kit/sub/index.ts': ['./sub'],
        })
      );

      expect(used.mappings).toEqual({ '@internal/kit': '/ws/libs/internal/src/kit/index.ts' });
    });

    // A deep import through the alias names a file, not an entry point: publishing it would make
    // assertMappingNames fail the build. It is still reported, so warnOnPublishedMappings can warn
    // once it is known which mappings are published.
    it('does not publish a non-barrel specifier a mapping imports, but reports it', () => {
      const used = run(
        kitFixture({
          'libs/internal/src/kit/sub/widget.component.ts': ['@internal/kit/sub/widget.component'],
        })
      );

      expect(used.mappings).toEqual({ '@internal/kit': '/ws/libs/internal/src/kit/index.ts' });
      expect(used.mappingImports).toEqual(
        new Map([['@internal/kit/sub/widget.component', 'libs/internal/src/kit/index.ts']])
      );
    });

    it('reports external and unresolved specifiers a mapping imports', () => {
      const used = run(kitFixture({}, ['rxjs']));

      expect(used.mappingImports).toEqual(new Map([['rxjs', 'libs/internal/src/kit/index.ts']]));
    });

    it('reports an asset specifier a mapping imports', () => {
      const projectData: ProjectData = {
        'src/main.ts': {
          imports: ['libs/internal/src/kit/index.ts'],
          rawImports: { 'libs/internal/src/kit/index.ts': ['@internal/kit'] },
        },
      };
      const deps = makeDeps(projectData, {
        '/ws/libs/internal/src/kit/index.ts':
          "import config from '@internal/kit/sub/config.json';\nexport { config };\n",
      });
      deps.analyzer = cannedAnalyzer(standInAnalyzer(deps.io), sheriffTable('/ws', projectData));

      expect(run(deps).mappingImports).toEqual(
        new Map([['@internal/kit/sub/config.json', 'libs/internal/src/kit/index.ts']])
      );
    });

    // The compile drops a type import, so neither row below ever reaches the browser (D39).
    const typeEdge = (specifier: string, file: string): WalkedEdge => ({
      specifier,
      file: path.join('/ws', file),
      kind: 'type',
    });

    it('D39: does not report a type-only subpath import a mapping makes', () => {
      const deps = kitFixture({});
      deps.analyzer = cannedAnalyzer(
        deps.analyzer,
        new Map([
          [
            path.join('/ws', 'libs/internal/src/kit/index.ts'),
            [
              typeEdge(
                '@internal/kit/sub/widget.component',
                'libs/internal/src/kit/sub/widget.component.ts'
              ),
            ],
          ],
        ])
      );

      expect(run(deps).mappingImports).toEqual(new Map());
    });

    it('D39: does not keep a mapping reached only by a type edge', () => {
      const deps = kitFixture({});
      deps.analyzer = cannedAnalyzer(
        deps.analyzer,
        new Map([
          [
            path.join('/ws', 'src/main.ts'),
            [typeEdge('@internal/kit', 'libs/internal/src/kit/index.ts')],
          ],
        ])
      );

      expect(run(deps).mappings).toEqual({});
    });

    it('does not report imports from outside a mapping', () => {
      const used = run(kitFixture({ 'libs/internal/src/kit/kit.module.ts': ['./kit.module'] }));

      expect(used.mappingImports).toEqual(new Map());
    });

    // Decided per import, not per file: the barrel naming '@org/ui' must not also publish a
    // nested index it reaches relatively, which an exact mapping matches under the same name.
    it('does not publish a relatively imported file under a specifier the file uses elsewhere', () => {
      const deps = makeDeps({
        'src/main.ts': {
          imports: ['libs/feature/index.ts'],
          rawImports: { 'libs/feature/index.ts': ['@org/feature'] },
          externalLibraries: [],
          unresolvedImports: [],
        },
        'libs/feature/index.ts': {
          imports: ['libs/ui/index.ts', 'libs/ui/deep/index.ts'],
          rawImports: {
            'libs/ui/index.ts': ['@org/ui'],
            'libs/ui/deep/index.ts': ['../ui/deep'],
          },
          externalLibraries: [],
          unresolvedImports: [],
        },
      } as unknown as ProjectData);

      const used = walkWith(
        deps,
        '/ws',
        ['src/main.ts'],
        []
      )({
        ...mappingsOf({ '@org/feature': '/ws/libs/feature', '@org/ui': '/ws/libs/ui' }),
      });

      expect(used.mappings).toEqual({
        '@org/feature': '/ws/libs/feature/index.ts',
        '@org/ui': '/ws/libs/ui/index.ts',
      });
    });
  });

  // Mapping paths spelled 'C:/ws/…' against imports built on 'c:/ws' (angular-adapter#117). Every
  // affected library is pruned and silently missing from remoteEntry.json, so the walk reports what
  // the pruned set alone cannot distinguish.
  describe('case-only mapping misses', () => {
    const caseOnly = /match a shared mapping only when case is ignored/;

    afterEach(() => {
      vi.restoreAllMocks();
    });

    // Resolved, so 'c:/ws' is absolute on every platform, as a real root is; the case stays.
    function runWith(
      sharedMappings: Record<string, string>,
      root = 'c:/ws',
      imports = ['libs/ui/button.ts']
    ) {
      const workspaceRoot = path.resolve(root);
      const deps = makeDeps(
        {
          'src/comp.ts': {
            imports,
            externalLibraries: [],
            unresolvedImports: [],
          },
        } as unknown as ProjectData,
        {},
        workspaceRoot
      );

      return walkWith(
        deps,
        workspaceRoot,
        [],
        []
      )({
        exposes: { './Comp': { file: 'src/comp.ts' } },
        ...mappingsOf(
          Object.fromEntries(Object.entries(sharedMappings).map(([k, v]) => [k, path.resolve(v)]))
        ),
      });
    }

    it('warns and prunes when the mapping key differs from the import by case alone', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const used = runWith({ '@org/ui/*': 'C:/ws/libs/ui/*' });

      expect(used.mappings).toEqual({});
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(caseOnly));
    });

    // A partial list sends the reader hunting for the rest, so every affected import is named.
    it('names every affected import so the mismatch is visible', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      runWith({ '@org/ui/*': 'C:/ws/libs/ui/*' }, 'c:/ws', [
        'libs/ui/button.ts',
        'libs/ui/card.ts',
      ]);

      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toContain(path.join('c:/ws', 'libs/ui/button.ts'));
      expect(warn.mock.calls[0]?.[0]).toContain(path.join('c:/ws', 'libs/ui/card.ts'));
    });

    it('stays silent when the import genuinely reaches no mapping', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const used = runWith({ '@org/unrelated/*': 'c:/ws/libs/unrelated/*' });

      expect(used.mappings).toEqual({});
      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(caseOnly));
    });

    it('stays silent when the mapping matches on the nose', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const used = runWith({ '@org/ui/*': path.join('c:/ws', 'libs/ui') + '/*' });

      expect(Object.keys(used.mappings)).toHaveLength(1);
      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(caseOnly));
    });
  });

  it('falls back to the provided entry points when no exposes are present', () => {
    const deps = makeDeps({
      'src/main.ts': { imports: [], externalLibraries: ['rxjs'], unresolvedImports: [] },
    } as unknown as ProjectData);

    const used = walkWith(
      deps,
      '/ws',
      ['src/main.ts'],
      []
    )({
      ...mappingsOf({}),
    });

    expect(used.reached).toContain('rxjs');
  });

  // A cwd root would resolve mappings against the wrong folder when the build runs from elsewhere.
  it('roots the scan at workspaceRoot, not cwd', () => {
    const deps = makeDeps({} as ProjectData, { '/ws/src/comp.ts': '' });
    const imports = vi.fn(() => []);
    deps.analyzer = { ...deps.analyzer, imports };

    walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
    });

    expect(imports).toHaveBeenCalledWith(path.join('/ws', 'src', 'comp.ts'));
  });

  // Joined onto the root unconditionally, '/ws/src/comp.ts' would become '/ws/ws/src/comp.ts'.
  it('walks from an absolute entry point as given', () => {
    const deps = makeDeps({} as ProjectData, { '/ws/src/comp.ts': '' });
    const imports = vi.fn(() => []);
    deps.analyzer = { ...deps.analyzer, imports };

    walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file: '/ws/src/comp.ts' } },
      ...mappingsOf({}),
    });

    expect(imports).toHaveBeenCalledWith(path.join('/ws', 'src', 'comp.ts'));
  });

  // The walk needs an existing file; the bundler also accepts these spellings, so they are valid
  // exposes.
  it.each([
    ['an extensionless expose', 'src/main', path.join('src', 'main.ts')],
    ['a folder expose', 'src/widget', path.join('src', 'widget', 'index.ts')],
  ])('walks from the file %s resolves to', (_, file, expected) => {
    const deps = makeDeps({} as ProjectData, {
      '/ws/src/main.ts': '',
      '/ws/src/widget/index.ts': '',
    });
    const imports = vi.fn(() => []);
    deps.analyzer = { ...deps.analyzer, imports };

    walkWith(
      deps,
      '/ws',
      [],
      []
    )({
      exposes: { './Comp': { file } },
      ...mappingsOf({}),
    });

    expect(imports).toHaveBeenCalledWith(path.join('/ws', expected));
  });

  it('names the expose file when nothing exists at it', () => {
    const deps = makeDeps({} as ProjectData);

    expect(() =>
      walkWith(
        deps,
        '/ws',
        [],
        []
      )({
        exposes: { './Comp': { file: 'src/missing' } },
        ...mappingsOf({}),
      })
    ).toThrow(/Entry point 'src\/missing' \(exposes\) does not exist/);
  });

  it('throws with nothing to walk from: no exposes, no entryPoints, nothing published unreached', () => {
    const deps = makeDeps({} as ProjectData);
    expect(() => walkWith(deps, '/ws', [], [])({ ...mappingsOf({}) })).toThrow(
      'No file to find the used shared packages from: expose a module in the federation config, ' +
        'pass the adapter option `entryPoints`, or list an entry in `secondaries.include`.'
    );
  });

  it('walks the adapter entry points next to exposes', () => {
    const deps = makeDeps({
      'src/comp.ts': { imports: [], externalLibraries: ['a'], unresolvedImports: [] },
      'src/other.ts': { imports: [], externalLibraries: ['b'], unresolvedImports: [] },
    } as unknown as ProjectData);

    const used = walkWith(
      deps,
      '/ws',
      ['src/other.ts'],
      []
    )({
      exposes: { './Comp': { file: 'src/comp.ts' } },
      ...mappingsOf({}),
    });

    expect([...used.reached]).toEqual(['a', 'b']);
  });

  // An adapter that guesses its entry file must hear about a wrong guess, exposes or not.
  it('names the adapter option when an entry point next to exposes does not exist', () => {
    const deps = makeDeps({
      'src/comp.ts': { imports: [], externalLibraries: [], unresolvedImports: [] },
    } as unknown as ProjectData);

    expect(() =>
      walkWith(
        deps,
        '/ws',
        ['src/main.ts'],
        []
      )({
        exposes: { './Comp': { file: 'src/comp.ts' } },
        ...mappingsOf({}),
      })
    ).toThrow("Entry point 'src/main.ts' (adapter option `entryPoints`) does not exist");
  });

  // The object is authoritative for a mapped specifier: the walk reads the file the bundle builds.
  describe('mapped specifiers resolve from the sharedMappings object', () => {
    const ROOT = path.resolve('/ws');
    const at = (rel: string) => path.join(ROOT, rel);

    // src/main.ts imports each specifier, which the canned analyzer resolves to `file`; the files
    // listed import `rxjs`, so reaching one shows in `external`.
    const walk = (
      edges: Record<string, string[]>,
      packages: Record<string, MappingPackageConfig>,
      { onDisk = [] as string[], importingRxjs = [] as string[], externals = [] as string[] } = {}
    ) => {
      const deps = makeDeps(
        {
          'src/main.ts': {
            imports: Object.keys(edges),
            rawImports: edges,
            externalLibraries: [],
            unresolvedImports: [],
          },
          ...Object.fromEntries(
            importingRxjs.map(file => [file, { imports: [], externalLibraries: ['rxjs'] }])
          ),
        } as unknown as ProjectData,
        Object.fromEntries(onDisk.map(file => [at(file), '']))
      );
      return walkWith(
        deps,
        ROOT,
        ['src/main.ts'],
        externals
      )({ sharedMappings: mappingTable(deps.io, packages, ROOT), mappingPackages: packages });
    };
    const ui = (target: string, extra: Partial<MappingPackageConfig> = {}) => ({
      '@org/ui': { entries: { '@org/ui': target }, ...extra },
    });

    it("takes the object's path over the one the analyzer resolves", () => {
      const used = walk({ 'libs/legacy/index.ts': ['@org/ui'] }, ui('libs/ui/index.ts'), {
        onDisk: ['libs/ui/index.ts'],
        importingRxjs: ['libs/ui/index.ts'],
      });

      expect(used.mappings).toEqual({ '@org/ui': at('libs/ui/index.ts') });
      expect([...used.reached]).toEqual(['rxjs']);
    });

    // Then the check on published names stops the build, instead of the file being inlined.
    it('keeps the slash of a specifier that resolves through a wildcard', () => {
      const packages = { '@org/ui': { entries: { '@org/ui/*': 'libs/ui/*' } } };
      const used = walk({ 'libs/ui/index.ts': ['@org/ui/'] }, packages);

      expect(used.mappings).toEqual({ '@org/ui/': at('libs/ui/index.ts') });
    });

    // TypeScript falls back past a missing target; the import is then no mapping (a Limit).
    it('leaves a specifier whose path names nothing to the analyzer, unshared', () => {
      const used = walk({ 'libs/ui/index.ts': ['@org/ui'] }, ui('libs/missing.ts'), {
        importingRxjs: ['libs/ui/index.ts'],
      });

      expect(used.mappings).toEqual({});
      expect([...used.reached]).toEqual(['rxjs']);
    });

    // So it is bundled into its importer from the file the bundler's tsconfig gives.
    it('leaves a specifier its package excludes to the analyzer', () => {
      const packages = {
        '@org/*': {
          entries: { '@org/*': 'libs/*/index.ts' },
          secondaries: { exclude: ['@org/legacy'] },
        },
      };
      const used = walk({ 'vendor/legacy.ts': ['@org/legacy'] }, packages, {
        onDisk: ['libs/legacy/index.ts'],
        importingRxjs: ['vendor/legacy.ts'],
      });

      expect(used.mappings).toEqual({});
      expect([...used.reached]).toEqual(['rxjs']);
    });

    it('lets an external win over the object', () => {
      const used = walk({ 'libs/ui/index.ts': ['@org/ui'] }, ui('libs/ui/index.ts'), {
        onDisk: ['libs/ui/index.ts'],
        importingRxjs: ['libs/ui/index.ts'],
        externals: ['@org/ui'],
      });

      expect(used.mappings).toEqual({});
      // The walk stops at it: `rxjs`, which only its file imports, is not reached.
      expect([...used.reached]).toEqual(['@org/ui']);
    });

    it.each([
      ['an extensionless path', 'libs/ui/index'],
      ['a folder', 'libs/ui'],
    ])('resolves %s like an import', (_, target) => {
      const used = walk({ 'libs/other/index.ts': ['@org/ui'] }, ui(target), {
        onDisk: ['libs/ui/index.ts'],
      });

      expect(used.mappings).toEqual({ '@org/ui': at('libs/ui/index.ts') });
    });

    it('resolves a path spelled .js to the .ts file it compiles from', () => {
      const used = walk({ 'libs/other/index.ts': ['@org/ui'] }, ui('libs/ui/index.js'), {
        onDisk: ['libs/ui/index.ts'],
      });

      expect(used.mappings).toEqual({ '@org/ui': at('libs/ui/index.ts') });
    });

    // A declaration is no module: the analyzer maps it to its script, which the walk must read.
    it('leaves a path naming a .d.ts to the analyzer', () => {
      const used = walk({ 'dist/ui/index.js': ['@org/ui'] }, ui('dist/ui/index.d.ts'), {
        onDisk: ['dist/ui/index.d.ts'],
        importingRxjs: ['dist/ui/index.js'],
      });

      expect([...used.reached]).toEqual(['rxjs']);
    });

    // A relative import never resolves through the object, even beside a catch-all key.
    it('leaves a relative specifier to the analyzer', () => {
      const used = walk(
        { 'src/shared/x.ts': ['../shared/x'] },
        { '*': { entries: { '*': 'libs/*' } } },
        {
          onDisk: ['shared/x.ts'],
          importingRxjs: ['src/shared/x.ts'],
        }
      );

      expect([...used.reached]).toEqual(['rxjs']);
    });

    it("maps a * entry's match through its path", () => {
      const used = walk(
        { 'libs/other/index.ts': ['@org/ui/button'] },
        { '@org/ui/*': { entries: { '@org/ui/*': 'libs/ui/*/index.ts' } } },
        { onDisk: ['libs/ui/button/index.ts'] }
      );

      expect(used.mappings).toEqual({ '@org/ui/button': at('libs/ui/button/index.ts') });
    });

    // An unshared alias to a mapping's file still counts it through the path table, which is what
    // lets that file evaluate twice (mapping-imports.md, Limits).
    it('counts a mapping file reached through an unshared alias', () => {
      const used = walk({ 'libs/ui/index.ts': ['@alias/ui'] }, ui('libs/ui/index.ts'), {
        onDisk: ['libs/ui/index.ts'],
      });

      expect(used.mappings).toEqual({ '@org/ui': at('libs/ui/index.ts') });
    });

    it('does nothing for a key nothing imports', () => {
      const used = walk({}, ui('libs/ui/index.ts'), { onDisk: ['libs/ui/index.ts'] });

      expect(used.mappings).toEqual({});
    });
  });
});
