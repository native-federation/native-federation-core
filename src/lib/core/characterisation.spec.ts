// Characterisation of today's shared and mapping selection: what a config publishes, per key, after
// normalize, planning and the record helpers (see __test-helpers__/characterisation/harness.ts).
//
// Rules for changing this file:
// - A snapshot change cites an INTENDED_DIFFS id in its PR, or it is a bug.
// - A row an intended diff covers is an explicit assertion named after that id (`D2: ...`), not a
//   snapshot, so the PR that changes it edits the assertion in view. It drops the obsolete snapshot
//   entry in the same change. A diff that moves many snapshots in one way lists them in its `rows`
//   instead (D12).
// - Rows keep their inputs as written today; a PR that changes a config form rewrites the inputs of
//   the rows using it, and leaves their expectations alone unless it cites a diff id.
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import {
  characterise as characteriseAt,
  projected,
  type Built,
  type Files,
  type Outcome,
  type Row,
} from './__test-helpers__/characterisation/harness.js';
import {
  INTENDED_DIFFS,
  type IntendedDiffId,
} from './__test-helpers__/characterisation/intended-diffs.js';
import type { ConfigHelpers } from '../config/__test-helpers__/config-helpers.js';
import { fromPackageJson } from '../config/from-package-json.js';
import { fromTsConfig } from '../typescript/from-ts-config.js';
import { mappingBundleOf, inferPackageFromSecondary, sharedBundleOf } from '../utils/normalize.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';
import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';

const workspaces: string[] = [];
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  for (const root of workspaces) fs.rmSync(root, { recursive: true, force: true });
});

// Each row gets a folder of its own, so no lookup cache can carry one row's packages into another.
// It stays empty: the files live in the harness's memory io.
function characterise(row: Row) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-characterisation-')));
  workspaces.push(root);
  return characteriseAt(row, root);
}

const AUTO = { singleton: true, strictVersion: true, requiredVersion: 'auto' } as const;

// The app: one exposed entry, src/main.ts, and the dependencies it declares.
function app(dependencies: Record<string, string>, extra: Files = {}): Files {
  return {
    'package.json': JSON.stringify({ name: 'shell', version: '1.0.0', dependencies }),
    'tsconfig.json': JSON.stringify({ compilerOptions: {} }),
    'federation.config.js': '',
    'src/main.ts': '',
    ...extra,
  };
}

// An installed package: an ESM `exports` package with one entry unless `manifest` says otherwise.
// `files` are relative to the package folder; index.js defaults to an empty module.
function installed(
  name: string,
  version: string,
  manifest: Record<string, unknown> = {},
  files: Record<string, string> = {},
  at = `node_modules/${name}`
): Files {
  const json = { name, version, type: 'module', exports: { '.': './index.js' }, ...manifest };
  return Object.fromEntries([
    [`${at}/package.json`, JSON.stringify(json)],
    ...Object.entries({ 'index.js': 'export {};', ...files }).map(([file, content]) => [
      `${at}/${file}`,
      content,
    ]),
  ]);
}

// Lazy, so a row that throws while the config evaluates reports it as its outcome.
const exposing =
  (
    shared: (h: ConfigHelpers) => FederationConfig['shared'],
    extra: Partial<FederationConfig> | ((h: ConfigHelpers) => Partial<FederationConfig>) = {}
  ) =>
  (h: ConfigHelpers): FederationConfig => ({
    name: 'shell',
    exposes: { './Main': './src/main.ts' },
    shared: shared(h),
    ...(typeof extra === 'function' ? extra(h) : extra),
  });

// src/main.ts imports these packages and nothing else.
const mainImports = (...packages: string[]) => ({
  'src/main.ts': { 'src/main.ts': { packages } },
});

const snapshotRow = (id: string, title: string, row: () => Row) =>
  it(`${id}: ${title}`, async () => {
    expect(projected(await characterise(row()))).toMatchSnapshot();
  });

const built = (outcome: Outcome): Built => {
  if ('throws' in outcome) throw new Error(`Expected a build, got: ${outcome.throws}`);
  return outcome;
};

const intended = (id: IntendedDiffId, title: string, test: () => Promise<void>) =>
  it(`${id}: ${title}`, async () => {
    expect(INTENDED_DIFFS[id]).toBeDefined();
    await test();
  });

// D48 moved only these rows' bareImports: a package that publishes only subpaths is listed by its
// name too, so its main entry stays bare.
const namedPackageRow = (id: string, title: string, bareImports: string[], row: () => Row) =>
  intended('D48', `${id}, ${title}`, async () => {
    const outcome = built(await characterise(row()));
    expect(outcome.bareImports).toEqual(bareImports);
    expect(outcome.projection).toMatchSnapshot();
  });

describe('characterisation: testing rows R1-R10', () => {
  namedPackageRow(
    'R1',
    'a secondary reached only through another shared package',
    ['a', 'b', 'b/sub'],
    () => ({
      files: {
        ...app({ a: '^1.0.0', b: '^2.0.0' }),
        ...installed('a', '1.0.0', {}, { 'index.js': "import 'b/sub';" }),
        ...installed(
          'b',
          '2.0.0',
          { exports: { '.': './index.js', './sub': './sub.js' } },
          { 'sub.js': 'export {};' }
        ),
      },
      config: exposing(h => h.fromPackageJson('package.json', AUTO)),
      scan: mainImports('a'),
    })
  );

  snapshotRow('R2', 'a package imported only by a computed specifier is pruned', () => ({
    files: {
      ...app(
        { a: '^1.0.0', icons: '^1.0.0' },
        { 'src/main.ts': "import 'a'; const name = 'icons'; import(name);" }
      ),
      ...installed('a', '1.0.0'),
      ...installed('icons', '1.0.0'),
    },
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('a'),
  }));

  snapshotRow('R3', 'keepAll keeps the secondaries of a reached package only', () => ({
    files: {
      ...app({ a: '^1.0.0', pre: '^1.0.0' }),
      ...installed(
        'a',
        '1.0.0',
        { exports: { '.': './index.js', './extra': './extra.js' } },
        { 'extra.js': 'export {};' }
      ),
      ...installed(
        'pre',
        '1.0.0',
        { exports: { '.': './index.js', './sub': './sub.js' } },
        { 'sub.js': 'export {};' }
      ),
    },
    config: exposing(h =>
      h.fromPackageJson('package.json', { ...AUTO, secondaries: { prune: false } })
    ),
    scan: mainImports('a'),
  }));

  snapshotRow('R4', 'a package reached transitively but not declared is not shared', () => ({
    files: {
      ...app({ a: '^1.0.0' }),
      ...installed('a', '1.0.0', {}, { 'index.js': "import 'peer';" }),
      ...installed('peer', '3.0.0'),
    },
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('a'),
  }));

  // 4.x and the earlier prereleases did not open `x`, whose package.json has no version (a
  // private workspace library), so `b`, which only `x` imports, was pruned.
  intended(
    'D64',
    'a package without a version is walked, so what it imports is shared',
    async () => {
      const projection = projected(
        await characterise({
          files: {
            ...app({ b: '^1.0.0' }),
            ...installed('x', '', { version: undefined }, { 'index.js': "import 'b';" }),
            ...installed('b', '1.0.0'),
          },
          config: exposing(h => h.fromPackageJson('package.json', AUTO)),
          scan: mainImports('x'),
        })
      );

      expect(Object.keys(projection.shared)).toEqual(['b']);
    }
  );

  namedPackageRow(
    'R5',
    'a root reached only through its secondary',
    ['p', 'p/sub', 'q', 'q/sub'],
    () => ({
      files: {
        ...app({ p: '^1.0.0', q: '^1.0.0' }),
        ...installed(
          'p',
          '1.0.0',
          { exports: { '.': './index.js', './sub': './sub.js' } },
          { 'sub.js': 'export {};' }
        ),
        ...installed(
          'q',
          '1.0.0',
          { exports: { '.': './index.js', './sub': './sub.js' } },
          { 'sub.js': 'export {};' }
        ),
      },
      config: exposing(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['p', 'q'])
          .override({ p: { ...AUTO }, q: { ...AUTO, secondaries: { prune: false } } })
      ),
      scan: mainImports('p/sub', 'q/sub'),
    })
  );

  // 4.x wrote this row as a top-level `skip: ['lib/internal']`, which now throws (D46).
  intended('D46', 'R6, an exclude drops a discovered secondary that is imported', async () => {
    const outcome = built(
      await characterise({
        files: {
          ...app({ lib: '^1.0.0' }),
          ...installed(
            'lib',
            '1.0.0',
            {
              exports: {
                '.': './index.js',
                './public': './public.js',
                './internal': './internal.js',
              },
            },
            { 'public.js': 'export {};', 'internal.js': 'export {};' }
          ),
        },
        config: exposing(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['lib'], { secondaries: { exclude: ['internal'] } })
        ),
        scan: mainImports('lib', 'lib/public', 'lib/internal'),
      })
    );

    expect(Object.keys(outcome.projection.shared)).toEqual(['lib', 'lib/public']);
    expect(outcome.bareImports).toEqual(['lib', 'lib/public']);
    expect(outcome.projection.warnings).toEqual([]);
  });

  intended('D10', 'R7, a shared key missing from package.json throws', async () => {
    const outcome = await characterise({
      files: { ...app({ a: '^1.0.0' }), ...installed('a', '1.0.0') },
      config: exposing(h =>
        h.fromPackageJson('package.json', AUTO).override({ a: { ...AUTO }, ghost: { ...AUTO } })
      ),
      scan: mainImports('a'),
    });

    expect(outcome).toMatchObject({
      throws: expect.stringContaining(".override() names 'ghost', which the dependencies of"),
    });
  });

  intended('D8', 'R8, a browser shared bundle gets no Node built-ins', async () => {
    const outcome = built(
      await characterise({
        files: {
          ...app({ a: '^1.0.0' }),
          ...installed('a', '1.0.0', {}, { 'index.js': "import 'fs'; import 'node:path';" }),
        },
        config: exposing(h => h.fromPackageJson('package.json', AUTO)),
        scan: mainImports('a'),
      })
    );

    expect(outcome.bareImports).toEqual(['a']);
  });

  snapshotRow('R9', 'a cycle and a self-reference in the package graph terminate', () => ({
    files: {
      ...app({ a: '^1.0.0', b: '^1.0.0' }),
      ...installed('a', '1.0.0', {}, { 'index.js': "import 'b';" }),
      ...installed('b', '1.0.0', {}, { 'index.js': "import 'a'; import 'b';" }),
    },
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('a'),
  }));

  // The pruned package's chunks no longer warns; 'a' drops its own name from its bareImports.
  intended(
    'D12',
    'R10, a package that sets chunks gets a bundle of its own, no warning',
    async () => {
      const projection = projected(
        await characterise({
          files: {
            ...app({ a: '^1.0.0', unused: '^1.0.0' }),
            ...installed('a', '1.0.0'),
            ...installed('unused', '1.0.0'),
          },
          config: exposing(h =>
            h.fromPackageJson('package.json', { ...AUTO }).patch(['unused'], { chunks: false })
          ),
          scan: mainImports('a'),
        })
      );

      expect(projection).toEqual({
        bundles: {
          [sharedBundleOf('a', { build: 'package' }, 'browser')]: {
            chunks: true,
            externals: [],
            platform: 'browser',
          },
        },
        mappings: {},
        shared: {
          a: {
            bundle: sharedBundleOf('a', { build: 'package' }, 'browser'),
            entry: 'node_modules/a/index.js',
            requiredVersion: '^1.0.0',
            singleton: true,
            strictVersion: true,
            version: '1.0.0',
          },
        },
        warnings: [],
      });
    }
  );
});

describe('characterisation: secondaries', () => {
  // The shape of @angular/common: explicit entry points and a wildcard for the locales.
  const common = (secondaries: Record<string, unknown>, ...imports: string[]): Row => ({
    files: {
      ...app({ common: '^1.0.0', peer: '^1.0.0' }),
      ...installed('peer', '1.0.0'),
      ...installed(
        'common',
        '1.0.0',
        {
          exports: {
            '.': './index.js',
            './http': './http.js',
            './testing': './testing.js',
            './locales/*': './locales/*.js',
          },
        },
        {
          'http.js': 'export {};',
          // Imports an optional peer, as a testing entry point might.
          'testing.js': "import 'peer';",
          'locales/de.js': 'export {};',
        }
      ),
    },
    config: exposing(h =>
      h.fromPackageJson('package.json', AUTO).patch(['common'], { secondaries })
    ),
    scan: mainImports('common', ...imports),
  });
  const sharedKeys = async (row: Row) => Object.keys(projected(await characterise(row)).shared);

  it('prune: false publishes every explicit export of a reached package, not its locales', async () => {
    expect(await sharedKeys(common({ prune: false }))).toEqual([
      'common',
      'common/http',
      'common/testing',
      'peer',
    ]);
  });

  it('prune: false with glob publishes the locales too', async () => {
    expect(await sharedKeys(common({ prune: false, glob: true }))).toEqual([
      'common',
      'common/http',
      'common/testing',
      'common/locales/de',
      'peer',
    ]);
  });

  it('prune: false with an exclude leaves the entry and what only it imports out', async () => {
    expect(await sharedKeys(common({ prune: false, exclude: ['testing'] }))).toEqual([
      'common',
      'common/http',
    ]);
  });

  it('glob with the default prune publishes only what is reached', async () => {
    expect(await sharedKeys(common({ glob: true }, 'common/locales/de'))).toEqual([
      'common',
      'common/locales/de',
    ]);
  });
});

describe('characterisation: package scan', () => {
  // Without keepAll, 4.x pruned ui too: an entry point counts only when it is imported itself.
  intended('D33', 'an asset import in a package file marks no keepAll package used', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app({ a: '^1.0.0', ui: '^1.0.0' }),
          ...installed('a', '1.0.0', {}, { 'index.js': "import 'ui/theme.css';" }),
          ...installed(
            'ui',
            '1.0.0',
            { exports: { '.': './index.js', './theme.css': './theme.css' } },
            { 'theme.css': '' }
          ),
        },
        config: exposing(h =>
          h.fromPackageJson('package.json', { ...AUTO, secondaries: { prune: false } })
        ),
        scan: mainImports('a'),
      })
    );

    // 4.x kept ui: keepAll keeps every entry point of a package something reaches.
    expect(Object.keys(projection.shared)).toEqual(['a']);
  });
});

// An isolated install: every package lives under node_modules/.pnpm and sees only its own
// dependencies, linked next to it; the app's direct dependencies are linked into node_modules.
describe('characterisation: install layouts', () => {
  const store = (name: string, version: string) => `node_modules/.pnpm/${name}@${version}`;

  snapshotRow('I1', "a package reached only through a dependency's own install", () => ({
    files: {
      ...app({ a: '^1.0.0', d: '^1.0.0' }),
      ...installed(
        'a',
        '1.0.0',
        {},
        { 'index.js': "import 'c';" },
        `${store('a', '1.0.0')}/node_modules/a`
      ),
      ...installed(
        'c',
        '1.0.0',
        {},
        { 'index.js': "import 'd';" },
        `${store('c', '1.0.0')}/node_modules/c`
      ),
      ...installed('d', '1.0.0', {}, {}, `${store('d', '1.0.0')}/node_modules/d`),
    },
    links: {
      'node_modules/a': `${store('a', '1.0.0')}/node_modules/a`,
      'node_modules/d': `${store('d', '1.0.0')}/node_modules/d`,
      [`${store('a', '1.0.0')}/node_modules/c`]: `${store('c', '1.0.0')}/node_modules/c`,
    },
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('a'),
  }));

  // `a` has its own `c` (which imports `y`) next to it; the root's `c` imports `x`.
  snapshotRow('I2', "a shared package reached through a dependency is the root's install", () => ({
    files: {
      ...app({ a: '^1.0.0', c: '^1.0.0', x: '^1.0.0', y: '^1.0.0' }),
      ...installed(
        'a',
        '1.0.0',
        {},
        { 'index.js': "import 'c';" },
        `${store('a', '1.0.0')}/node_modules/a`
      ),
      ...installed('c', '1.0.0', {}, { 'index.js': "import 'x';" }),
      ...installed(
        'c',
        '2.0.0',
        {},
        { 'index.js': "import 'y';" },
        `${store('c', '2.0.0')}/node_modules/c`
      ),
      ...installed('x', '1.0.0'),
      ...installed('y', '1.0.0'),
    },
    links: {
      'node_modules/a': `${store('a', '1.0.0')}/node_modules/a`,
      [`${store('a', '1.0.0')}/node_modules/c`]: `${store('c', '2.0.0')}/node_modules/c`,
    },
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('a'),
  }));
});

describe('characterisation: config forms', () => {
  intended('D2', 'a raw object literal defaults singleton and strictVersion to true', async () => {
    const projection = projected(
      await characterise({
        files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
        config: exposing(() => ({ packages: { rxjs: { requiredVersion: '^7.0.0' } } })),
        scan: mainImports('rxjs'),
      })
    );

    expect(projection.shared['rxjs']).toMatchObject({ singleton: true, strictVersion: true });
  });

  intended('D12', 'a cfg passed to fromPackageJson without build builds per package', async () => {
    const projection = projected(
      await characterise({
        files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
        config: exposing(h => h.fromPackageJson('package.json', AUTO)),
        scan: mainImports('rxjs'),
      })
    );

    expect(projection.shared['rxjs']).toMatchObject({
      bundle: sharedBundleOf('rxjs', { build: 'package' }, 'browser'),
    });
  });

  intended('D66', "build: 'separate' throws, naming the guide", async () => {
    const outcome = await characterise({
      files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
      config: exposing(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .patch(['rxjs'], { build: 'separate' } as unknown as DependencyConfig)
      ),
      scan: mainImports('rxjs'),
    });

    expect(outcome).toMatchObject({
      throws:
        "Shared package 'rxjs' sets build: 'separate'; a shared package takes 'package' (the " +
        "default) or 'pool'. See https://native-federation.com/docs/v5/migration#build.",
    });

    const mapping = await characterise({
      files: { ...app({}), 'libs/ui/index.ts': 'export {};' },
      config: exposing(
        () => undefined,
        () => ({
          sharedMappings: {
            packages: {
              '@org/ui': {
                build: 'separate' as 'package',
                entries: { '@org/ui': 'libs/ui/index.ts' },
              },
            },
          },
        })
      ),
    });

    expect(mapping).toMatchObject({
      throws:
        "Shared mapping package '@org/ui' sets build: 'separate'; each mapping package is built " +
        "in a bundle of its own (build: 'package', the default). See " +
        'https://native-federation.com/docs/v5/migration#build.',
    });
  });

  intended('D26', 'a hand-written key without requiredVersion publishes ~installed', async () => {
    const projection = projected(
      await characterise({
        files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
        config: exposing(() => ({ packages: { rxjs: { singleton: true, strictVersion: true } } })),
        scan: mainImports('rxjs'),
      })
    );

    expect(projection.shared['rxjs']).toMatchObject({
      requiredVersion: '~7.8.0',
      version: '7.8.1',
    });
  });

  // F14-14 applied `{ range }` to the declared '~7.5.0', giving '^7.5.0'.
  intended(
    'D60',
    'a fromPackageJson { range } applies to the installed version, floored',
    async () => {
      const projection = projected(
        await characterise({
          files: { ...app({ rxjs: '~7.5.0' }), ...installed('rxjs', '7.8.1') },
          config: exposing(h =>
            h.fromPackageJson('package.json', { ...AUTO, requiredVersion: { range: '^' } })
          ),
          scan: mainImports('rxjs'),
        })
      );

      expect(projection.shared['rxjs']).toMatchObject({
        requiredVersion: '^7.0.0',
        version: '7.8.1',
      });
    }
  );

  // 4.x published '~0.3.0' for it, as for a declared protocol value.
  intended('D62', 'a hand-written requiredVersion semver cannot read throws', async () => {
    const outcome = await characterise({
      files: { ...app({ ws: 'workspace:*' }), ...installed('ws', '0.3.0') },
      config: exposing(() => ({ packages: { ws: { requiredVersion: 'workspace:*' } } })),
      scan: mainImports('ws'),
    });

    expect(outcome).toMatchObject({
      throws:
        `'ws' sets requiredVersion "workspace:*", which is not a semver range. Write one such as ` +
        "'^1.2.0', or 'auto'.",
    });
  });

  // 4.x published '^7.8.1'.
  intended(
    'D60',
    'a hand-written { range } applies to the installed version, floored',
    async () => {
      const projection = projected(
        await characterise({
          files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
          config: exposing(() => ({ packages: { rxjs: { requiredVersion: { range: '^' } } } })),
          scan: mainImports('rxjs'),
        })
      );

      expect(projection.shared['rxjs']).toMatchObject({
        requiredVersion: '^7.0.0',
        version: '7.8.1',
      });
    }
  );

  // 4.x published the version as the range: '7.1.0'.
  const topLevelVersion: Array<[string, (h: ConfigHelpers) => FederationConfig['shared']]> = [
    ['a hand-written key', () => ({ packages: { rxjs: { version: '7.1.0' } as never } })],
    [
      'the fromPackageJson cfg',
      h => h.fromPackageJson('package.json', { version: '7.1.0' } as never),
    ],
    [
      'a .patch',
      h => h.fromPackageJson('package.json').patch(['rxjs'], { version: '7.1.0' } as never),
    ],
  ];
  for (const [where, shared] of topLevelVersion) {
    intended('D23', `version on ${where} throws, naming requiredVersion`, async () => {
      const outcome = await characterise({
        files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
        config: exposing(shared),
        scan: mainImports('rxjs'),
      });

      expect(outcome).toMatchObject({
        throws:
          'version on a shared package was removed in v5. Use requiredVersion for the range, or ' +
          'requiredVersion: { version } to override the installed version. See ' +
          'https://native-federation.com/docs/v5/migration#version.',
      });
    });
  }

  intended('D26', 'a hand-written key installed without a version throws', async () => {
    const outcome = await characterise({
      files: {
        ...app({ rxjs: '^7.0.0' }),
        'node_modules/rxjs/package.json': JSON.stringify({ name: 'rxjs', type: 'module' }),
        'node_modules/rxjs/index.js': 'export {};',
      },
      config: exposing(() => ({ packages: { rxjs: {} } })),
      scan: mainImports('rxjs'),
    });

    expect(outcome).toMatchObject({
      throws:
        "Shared package 'rxjs' resolves to <ws>/node_modules/rxjs/package.json, which has no " +
        'exact version. Add one, or set requiredVersion: { version }.',
    });
  });

  // 4.x published the protocol value itself: 'workspace:*'.
  intended('D61', 'a protocol value over an install without a version throws', async () => {
    const outcome = await characterise({
      files: {
        ...app({ ws: 'workspace:*' }),
        'node_modules/ws/package.json': JSON.stringify({ name: 'ws', type: 'module' }),
        'node_modules/ws/index.js': 'export {};',
      },
      config: exposing(h => h.fromPackageJson('package.json', AUTO)),
      scan: mainImports('ws'),
    });

    expect(outcome).toMatchObject({
      throws:
        "Shared package 'ws' resolves to <ws>/node_modules/ws/package.json, which has no " +
        'exact version. Add one, or set requiredVersion: { version }.',
    });
  });

  intended(
    'D26',
    'a .patch with a string requiredVersion publishes the installed version',
    async () => {
      const projection = projected(
        await characterise({
          files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
          config: exposing(h =>
            h.fromPackageJson('package.json', AUTO).patch(['rxjs'], { requiredVersion: '~7.8.0' })
          ),
          scan: mainImports('rxjs'),
        })
      );

      expect(projection.shared['rxjs']).toMatchObject({
        requiredVersion: '~7.8.0',
        version: '7.8.1',
      });
    }
  );

  // 4.x published a written range whether or not the installed version satisfied it.
  intended('D16', 'a written range the installed version fails throws', async () => {
    const outcome = await characterise({
      files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
      config: exposing(h =>
        h.fromPackageJson('package.json', AUTO).patch(['rxjs'], { requiredVersion: '^8.0.0' })
      ),
      scan: mainImports('rxjs'),
    });

    expect(outcome).toMatchObject({
      throws:
        "'rxjs' requires '^8.0.0', which its version 7.8.1 does not satisfy. Provide a version " +
        'in that range, change the range, or derive one from the provided version with ' +
        "requiredVersion: { range: '~' }.",
    });
  });

  intended('D54', 'a declared package that is not installed throws, reached or not', async () => {
    const outcome = await characterise({
      files: { ...app({ a: '^1.0.0', ghost: '^1.0.0' }), ...installed('a', '1.0.0') },
      config: exposing(h => h.fromPackageJson('package.json', AUTO)),
      scan: mainImports('a'),
    });

    expect(outcome).toMatchObject({ throws: "Could not resolve 'ghost' from <ws>." });
  });

  // Externals win (D41): the external keys are dropped before any package is looked up, so the
  // host's package need not be installed.
  intended(
    'D54',
    'a declared package an external covers builds uninstalled, with a warning',
    async () => {
      const projection = projected(
        await characterise({
          files: { ...app({ a: '^1.0.0', 'host-sdk': '^1.0.0' }), ...installed('a', '1.0.0') },
          config: exposing(h => h.fromPackageJson('package.json', AUTO), {
            externals: ['host-sdk'],
          }),
          scan: mainImports('a', 'host-sdk'),
        })
      );

      expect(Object.keys(projection.shared)).toEqual(['a']);
      expect(projection.warnings).toEqual([
        "'host-sdk' is declared in shared but matches the external 'host-sdk'; externals win, so " +
          "it is not built or published. To silence this, leave 'host-sdk' out of shared, e.g. " +
          "with fromPackageJson(...).skip(['host-sdk']).",
      ]);
    }
  );

  // The shape and subpath checks run over every key before externals drop any.
  intended('D24', 'a subpath key an external covers still throws', async () => {
    const outcome = await characterise({
      files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
      config: exposing(() => ({ packages: { 'rxjs/operators': {} } }), {
        externals: ['rxjs'],
      }),
      scan: mainImports('rxjs'),
    });

    expect(outcome).toMatchObject({
      throws: expect.stringContaining("A subpath in shared.packages ('rxjs/operators')"),
    });
  });

  intended('D54', 'a hand-written key that is not installed throws', async () => {
    const outcome = await characterise({
      files: { ...app({ ghost: '^1.0.0' }) },
      config: exposing(() => ({ packages: { ghost: { ...AUTO, requiredVersion: '^1.0.0' } } })),
      scan: mainImports(),
    });

    expect(outcome).toMatchObject({ throws: "Could not resolve 'ghost' from <ws>." });
  });

  // A spec that calls the exported helper instead of the row's reads the real, empty folder.
  it('the exported fromPackageJson inside the harness reads the real disk', async () => {
    const outcome = await characterise({
      files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
      config: exposing(() => fromPackageJson('package.json', AUTO)),
      scan: mainImports('rxjs'),
    });

    expect(outcome).toMatchObject({ throws: "Could not resolve '<ws>/package.json'." });
  });

  it('the exported fromTsConfig inside the harness reads the real disk', async () => {
    const outcome = await characterise({
      files: app({}),
      config: exposing(() => undefined, { sharedMappings: fromTsConfig('tsconfig.json') }),
    });

    expect(outcome).toMatchObject({
      throws: expect.stringContaining(
        "fromTsConfig('tsconfig.json') reads <ws>/tsconfig.json, which"
      ),
    });
  });

  intended('D3', 'a missing shared shares nothing', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app({ a: '^1.0.0', b: '^2.0.0' }),
          ...installed('a', '1.0.0'),
          ...installed('b', '2.0.0'),
        },
        config: exposing(() => undefined),
        scan: mainImports('a'),
      })
    );

    expect(projection.shared).toEqual({});
    expect(projection.warnings).toEqual([]);
  });

  intended('D3', 'a shared that selects nothing warns once', async () => {
    const projection = projected(
      await characterise({
        files: { ...app({ a: '^1.0.0' }), ...installed('a', '1.0.0') },
        config: exposing(() => ({})),
        scan: mainImports('a'),
      })
    );

    expect(projection.shared).toEqual({});
    expect(projection.warnings).toEqual([
      'shared selects no package, so nothing is shared. Check its .only() and .skip() calls, ' +
        'or leave shared out.',
    ]);
  });

  // 4.x shared every mapping something reached; normalize logs one info line instead.
  intended('D3', 'a missing sharedMappings shares no mapping', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app(
            {},
            {
              'tsconfig.json': JSON.stringify({
                compilerOptions: {
                  paths: {
                    '@org/ui': ['libs/ui/src/index.ts'],
                    '@org/utils': ['libs/utils/src/index.ts'],
                  },
                },
              }),
            }
          ),
          'libs/ui/package.json': JSON.stringify({ name: '@org/ui', version: '1.2.3' }),
          'libs/ui/src/index.ts': 'export {};',
          'libs/utils/package.json': JSON.stringify({ name: '@org/utils', version: '2.0.0' }),
          'libs/utils/src/index.ts': 'export {};',
        },
        config: exposing(() => undefined),
        scan: {
          'src/main.ts': { 'src/main.ts': { files: { 'libs/ui/src/index.ts': '@org/ui' } } },
        },
      })
    );

    expect(projection.mappings).toEqual({});
    expect(projection.warnings).toEqual([]);
  });

  // One library per paths key, each at libs/<last segment>/index.ts; src/main.ts imports each by
  // its key, so nothing is pruned.
  const libFile = (name: string) => `libs/${name.slice(name.lastIndexOf('/') + 1)}/index.ts`;
  const mappedLibraries = (
    names: string[],
    sharedMappings: (h: ConfigHelpers) => FederationConfig['sharedMappings'],
    files: Files = {}
  ): Row => ({
    files: {
      ...app(
        {},
        {
          'tsconfig.json': JSON.stringify({
            compilerOptions: { paths: Object.fromEntries(names.map(n => [n, [libFile(n)]])) },
          }),
        }
      ),
      ...Object.fromEntries(names.map(n => [libFile(n), 'export {};'])),
      ...files,
    },
    config: exposing(
      () => undefined,
      h => ({ sharedMappings: sharedMappings(h) })
    ),
    scan: {
      'src/main.ts': {
        'src/main.ts': { files: Object.fromEntries(names.map(n => [libFile(n), n])) },
      },
    },
  });

  // 4.x published version: '' and requiredVersion: ''.
  intended('D19', 'a library with no version up to the root throws, naming the fix', async () => {
    const row = mappedLibraries(['@org/ui'], h => h.fromTsConfig('tsconfig.json'));
    row.files['package.json'] = JSON.stringify({ name: 'shell' });

    expect(await characterise(row)).toMatchObject({
      throws:
        'These shared mapping packages have no version: no package.json from their library up ' +
        "to the workspace root sets one.\n- '@org/ui', read from libs/ui\nAdd a version to the " +
        "workspace root package.json, which covers all of them, or to each library's, or set one " +
        "with .patch(['@org/ui'], { version }), written after any .package() that groups it.",
    });
  });

  // 4.x published the literal "auto" (D19), then the unfloored '~1.2.3'.
  intended('D17', "requiredVersion: 'auto' on the base takes the floored ~ default", async () => {
    const { mappings } = projected(
      await characterise(
        mappedLibraries(
          ['@org/ui'],
          h => h.fromTsConfig('tsconfig.json', { requiredVersion: 'auto' }),
          {
            'libs/ui/package.json': JSON.stringify({ name: '@org/ui', version: '1.2.3' }),
          }
        )
      )
    );

    expect(mappings['@org/ui']).toMatchObject({ version: '1.2.3', requiredVersion: '~1.2.0' });
  });

  // 4.x warned that '~app' does not follow npm package naming.
  intended('D22', 'a name npm would not publish is published without a warning', async () => {
    const { mappings, warnings } = projected(
      await characterise(mappedLibraries(['~app/utils'], h => h.fromTsConfig('tsconfig.json')))
    );

    expect(Object.keys(mappings)).toEqual(['~app/utils']);
    expect(warnings).toEqual([]);
  });

  // 4.x published it; now one error, also with strictImports: false.
  intended('D22', "a name with a ':' fails the build whatever strictImports says", async () => {
    const row = mappedLibraries(['@org/a:utils'], h => h.fromTsConfig('tsconfig.json'));
    const config = row.config;
    row.config = h => ({
      ...config(h),
      features: { strictImports: false },
    });

    expect(await characterise(row)).toMatchObject({
      throws:
        "These sharedMappings names cannot be published:\n- '@org/a:utils' has a ':', which can " +
        'make a URL read it as a scheme.\nRename it (its paths key or entry), or leave it out ' +
        'of sharedMappings.',
    });
  });

  // 4.x bundled both in 'mapping-org_ui', the npm-style name.
  intended('D36', "build: 'package' bundles each mapping package apart", async () => {
    const { mappings } = projected(
      await characterise(
        mappedLibraries(['@org/ui/a', '@org/ui/b'], h =>
          h.fromTsConfig('tsconfig.json').patch(['@org/ui/a', '@org/ui/b'], { build: 'package' })
        )
      )
    );

    expect(mappings['@org/ui/a']?.bundle).toBe(mappingBundleOf('@org/ui/a'));
    expect(mappings['@org/ui/b']?.bundle).toBe(mappingBundleOf('@org/ui/b'));
  });

  // The warning reads what is published, not what is reached: @org/ui is only included.
  it('warns on a subpath of a mapping published unreached', async () => {
    const row = mappedLibraries(['@org/ui', '@org/feature'], h =>
      h.fromTsConfig('tsconfig.json').patch(['@org/ui'], { secondaries: { include: ['@org/ui'] } })
    );
    row.scan = {
      'src/main.ts': {
        'src/main.ts': { files: { 'libs/feature/index.ts': '@org/feature' } },
        'libs/feature/index.ts': { packages: ['@org/ui/button.js'] },
      },
    };

    expect(projected(await characterise(row)).warnings).toContain(
      "'libs/feature/index.ts' imports '@org/ui/button.js', a subpath of the shared mapping " +
        "'@org/ui'. The bundler keeps it external, but the import map cannot resolve it. Import a " +
        'mapping by its exact name instead.'
    );
  });

  // 4.x dropped it without a word.
  intended('D38', 'preload on a mapping is published on its record', async () => {
    const { mappings } = projected(
      await characterise(
        mappedLibraries(['@org/ui'], h =>
          h.fromTsConfig('tsconfig.json').patch(['@org/ui'], { preload: true })
        )
      )
    );

    expect(mappings['@org/ui']).toMatchObject({ preload: true });
  });

  // 4.x kept the later key; until now both were published with a warning. One file is one module.
  intended('D37', 'two keys on one file throw, naming both', async () => {
    expect(
      await characterise({
        files: {
          ...app(
            {},
            {
              'tsconfig.json': JSON.stringify({
                compilerOptions: {
                  paths: {
                    '@org/ui': ['libs/ui/src/index.ts'],
                    '@legacy/ui': ['libs/ui/src/index.ts'],
                  },
                },
              }),
            }
          ),
          'libs/ui/package.json': JSON.stringify({ name: '@org/ui', version: '1.2.3' }),
          'libs/ui/src/index.ts': 'export {};',
        },
        config: exposing(
          () => undefined,
          // Each is published unreached.
          h => ({
            sharedMappings: h
              .fromTsConfig('tsconfig.json')
              .patch(['@org/ui'], { secondaries: { include: ['@org/ui'] } })
              .patch(['@legacy/ui'], { secondaries: { include: ['@legacy/ui'] } }),
          })
        ),
      })
    ).toMatchObject({
      throws: "'@org/ui' and '@legacy/ui' both map to libs/ui/src/index.ts; skip one.",
    });
  });

  // TypeScript resolves '@org/ui/button' to the same file in either key order (shared-mappings.md).
  // Both are published unreached, so the listing picks the file.
  const twoKeyRows = [
    {
      title: 'an exact key beats a wildcard expanding to its name',
      paths: { '@org/ui/button': ['libs/other/button.ts'], '@org/ui/*': ['libs/ui/src/*'] },
      files: ['libs/other/button.ts', 'libs/ui/src/button.ts'],
      resolves: 'libs/other/button.ts',
    },
    {
      title: 'the longer wildcard prefix beats the shorter',
      // `'@org/*'` targets index.ts: with `libs/*` it would also publish `@org/ui/src/button` on the
      // file `'@org/ui/*'` maps `@org/ui/button` to, and one file takes one specifier.
      paths: { '@org/ui/*': ['libs/ui/src/*'], '@org/*': ['libs/*/index.ts'] },
      files: ['libs/ui/src/button.ts', 'libs/ui/button/index.ts'],
      resolves: 'libs/ui/src/button.ts',
    },
  ];
  for (const { title, paths, files, resolves } of twoKeyRows) {
    for (const order of ['as listed', 'reversed']) {
      intended('D40', `${title}, keys ${order}`, async () => {
        const keys =
          order === 'as listed' ? paths : Object.fromEntries(Object.entries(paths).reverse());
        const { mappings, warnings } = projected(
          await characterise({
            files: {
              ...app({}, { 'tsconfig.json': JSON.stringify({ compilerOptions: { paths: keys } }) }),
              ...Object.fromEntries(files.map(file => [file, 'export {};'])),
            },
            config: exposing(
              () => undefined,
              h => ({
                // Each key includes itself: a literal include resolves only in its own package.
                sharedMappings: Object.keys(keys).reduce(
                  (builder, key) =>
                    builder.patch([key], { secondaries: { glob: true, include: [key] } }),
                  h.fromTsConfig('tsconfig.json')
                ),
              })
            ),
          })
        );

        expect(mappings['@org/ui/button']?.path).toBe(resolves);
        expect(warnings).toEqual([]);
        const published = Object.values(mappings).map(m => m.path);
        expect(new Set(published).size).toBe(published.length);
      });
    }
  }

  snapshotRow('C1', 'mappings with a build of their own and a declared package', () => ({
    files: {
      ...app(
        {},
        {
          'tsconfig.json': JSON.stringify({
            compilerOptions: {
              paths: {
                '@org/ui': ['libs/ui/src/index.ts'],
                '@org/utils': ['libs/utils/src/index.ts'],
                '@org/data/core': ['libs/data/core/index.ts'],
                '@org/data/http': ['libs/data/http/index.ts'],
              },
            },
          }),
        }
      ),
      'libs/ui/package.json': JSON.stringify({ name: '@org/ui', version: '1.2.3' }),
      'libs/ui/src/index.ts': 'export {};',
      'libs/utils/src/index.ts': 'export {};',
      'libs/data/package.json': JSON.stringify({ name: '@org/data', version: '3.1.0' }),
      'libs/data/core/index.ts': 'export {};',
      'libs/data/http/index.ts': 'export {};',
    },
    config: exposing(
      () => undefined,
      h => ({
        sharedMappings: h.fromTsConfig('tsconfig.json').package('@org/data'),
      })
    ),
    scan: {
      'src/main.ts': {
        'src/main.ts': {
          files: {
            'libs/ui/src/index.ts': '@org/ui',
            'libs/utils/src/index.ts': '@org/utils',
            'libs/data/core/index.ts': '@org/data/core',
            'libs/data/http/index.ts': '@org/data/http',
          },
        },
      },
    },
  }));

  snapshotRow('C2', 'no tsconfig shares no mappings', () => ({
    files: (() => {
      const files = app({ a: '^1.0.0' });
      delete files['tsconfig.json'];
      return { ...files, ...installed('a', '1.0.0') };
    })(),
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('a'),
    options: { tsConfig: undefined },
  }));

  // 4.x published only 'w': a wildcard export was listed only with resolveGlob.
  intended('D21', 'C3, a reached entry point under a wildcard export is published', async () => {
    const outcome = built(
      await characterise({
        files: {
          ...app({ w: '^1.0.0' }),
          ...installed(
            'w',
            '1.0.0',
            { exports: { '.': './index.js', './*': './dist/*.js' } },
            { 'dist/a.js': 'export {};', 'dist/b.js': 'export {};' }
          ),
        },
        config: exposing(h => h.fromPackageJson('package.json', AUTO)),
        scan: mainImports('w', 'w/a'),
      })
    );

    expect(Object.keys(outcome.projection.shared)).toEqual(['w', 'w/a']);
    expect(outcome.projection.shared['w/a']).toMatchObject({ entry: 'node_modules/w/dist/a.js' });
    expect(outcome.bareImports).toEqual(['w', 'w/a']);
  });

  // 4.x crawled the folders: 'legacy/internal/deep' and 'legacy/sub' were published too.
  intended('D7', 'a package without exports publishes no crawled secondaries', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app({ legacy: '^1.0.0' }),
          ...installed(
            'legacy',
            '1.0.0',
            { type: undefined, exports: undefined, main: 'index.js' },
            {
              'sub/package.json': JSON.stringify({ main: 'index.js' }),
              'sub/index.js': 'export {};',
              'internal/deep/package.json': JSON.stringify({ main: 'index.js' }),
              'internal/deep/index.js': 'export {};',
            }
          ),
        },
        config: exposing(h =>
          h.fromPackageJson('package.json', { ...AUTO, secondaries: { prune: false } })
        ),
        scan: mainImports('legacy'),
      })
    );

    expect(Object.keys(projection.shared)).toEqual(['legacy']);
  });

  // C4: the names 4.x skipped by default. The canned scan gives src/main.ts a value edge to
  // `@types/node`, which no real file has, so v5 shares it here; the row guards the runtime packages.
  const skippedByDefault = (): Row => {
    const names = [
      '@softarc/native-federation',
      '@softarc/native-federation-core',
      '@softarc/native-federation-node',
      '@softarc/native-federation-esbuild',
      '@softarc/native-federation-runtime',
      '@softarc/native-federation-orchestrator',
      'vanilla-native-federation',
      'es-module-shims',
      'tslib',
      '@types/node',
    ];
    return {
      files: {
        ...app(Object.fromEntries(names.map(name => [name, '^1.0.0']))),
        ...Object.assign({}, ...names.map(name => installed(name, '1.0.0'))),
      },
      config: exposing(h => h.fromPackageJson('package.json', AUTO)),
      scan: mainImports(...names),
    };
  };

  intended('D1', "C4, 'tslib/' never matched, so tslib is shared", async () => {
    const projection = projected(await characterise(skippedByDefault()));

    expect(projection.shared['tslib']).toMatchObject({ version: '1.0.0' });
  });

  intended('D13', 'C4, only the runtime packages are left out', async () => {
    const projection = projected(await characterise(skippedByDefault()));

    expect(Object.keys(projection.shared).sort()).toEqual([
      '@softarc/native-federation',
      '@softarc/native-federation-core',
      '@softarc/native-federation-esbuild',
      '@softarc/native-federation-node',
      '@types/node',
      'tslib',
    ]);
  });

  snapshotRow('C5', 'two installed copies of one package record the hoisted one', () => ({
    files: {
      ...app({ a: '^1.0.0', b: '^1.0.0' }),
      ...installed('a', '1.0.0'),
      ...installed('b', '1.0.0', {}, { 'index.js': "import 'a';" }),
      ...installed('a', '2.0.0', {}, {}, 'node_modules/b/node_modules/a'),
    },
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('a', 'b'),
  }));

  snapshotRow('C6', "two package.json files declaring one name: the app's wins", () => ({
    files: {
      ...app({ rxjs: '^7.0.0' }),
      'apps/shell/package.json': JSON.stringify({
        name: 'shell-app',
        version: '1.0.0',
        dependencies: { rxjs: '~7.8.0' },
      }),
      'apps/shell/src/main.ts': '',
      ...installed('rxjs', '7.8.1'),
    },
    config: h => ({
      name: 'shell',
      exposes: { './Main': './apps/shell/src/main.ts' },
      shared: h.fromPackageJson('apps/shell/package.json', AUTO),
    }),
    scan: { 'apps/shell/src/main.ts': { 'apps/shell/src/main.ts': { packages: ['rxjs'] } } },
  }));

  // M6: the app folder has its own rxjs 7.5.0, the root's is 7.8.1. Every package is looked up from
  // the workspace root (D53), whose rxjs fails the app's declared '~7.5.0': 4.x published that range
  // anyway, the pnpm Limit in shared-packages.md.
  intended('D16', 'M6, a declared range the root install fails throws', async () => {
    const outcome = await characterise({
      files: {
        ...app({ rxjs: '^7.0.0' }),
        'apps/shell/package.json': JSON.stringify({
          name: 'shell-app',
          version: '1.0.0',
          dependencies: { rxjs: '~7.5.0', a: '^1.0.0', b: '^1.0.0' },
        }),
        'apps/shell/src/main.ts': '',
        ...installed('rxjs', '7.8.1', {}, { 'index.js': "import 'a';" }),
        ...installed(
          'rxjs',
          '7.5.0',
          {},
          { 'index.js': "import 'b';" },
          'apps/shell/node_modules/rxjs'
        ),
        ...installed('a', '1.0.0'),
        ...installed('b', '1.0.0'),
      },
      config: h => ({
        name: 'shell',
        exposes: { './Main': './apps/shell/src/main.ts' },
        shared: h.fromPackageJson('apps/shell/package.json', AUTO),
      }),
      scan: { 'apps/shell/src/main.ts': { 'apps/shell/src/main.ts': { packages: ['rxjs'] } } },
    });

    expect(outcome).toMatchObject({
      throws: expect.stringContaining(
        "'rxjs' requires '~7.5.0', which its version 7.8.1 does not satisfy."
      ),
    });
  });

  // The same workspace with a range derived from the root install: what D53 looks up builds.
  intended(
    'D53',
    'M6, a package declared in a sub-project is looked up from the root',
    async () => {
      const projection = projected(
        await characterise({
          files: {
            ...app({ rxjs: '^7.0.0' }),
            'apps/shell/package.json': JSON.stringify({
              name: 'shell-app',
              version: '1.0.0',
              dependencies: { rxjs: '~7.5.0', a: '^1.0.0', b: '^1.0.0' },
            }),
            'apps/shell/src/main.ts': '',
            ...installed('rxjs', '7.8.1', {}, { 'index.js': "import 'a';" }),
            ...installed(
              'rxjs',
              '7.5.0',
              {},
              { 'index.js': "import 'b';" },
              'apps/shell/node_modules/rxjs'
            ),
            ...installed('a', '1.0.0'),
            ...installed('b', '1.0.0'),
          },
          config: h => ({
            name: 'shell',
            exposes: { './Main': './apps/shell/src/main.ts' },
            shared: h
              .fromPackageJson('apps/shell/package.json', AUTO)
              .patch(['rxjs'], { requiredVersion: { range: '~' } }),
          }),
          scan: { 'apps/shell/src/main.ts': { 'apps/shell/src/main.ts': { packages: ['rxjs'] } } },
        })
      );

      expect(projection.shared['rxjs']).toMatchObject({
        version: '7.8.1',
        entry: 'node_modules/rxjs/index.js',
        requiredVersion: '~7.8.0',
      });
      expect(Object.keys(projection.shared).sort()).toEqual(['a', 'rxjs']);
    }
  );

  intended('D67', 'pool members that disagree on chunks throw', async () => {
    await expect(
      characterise({
        files: {
          ...app({ a: '^1.0.0', b: '^1.0.0' }),
          ...installed('a', '1.0.0'),
          ...installed('b', '1.0.0'),
        },
        config: exposing(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['b'], { build: 'pool', pool: 'p', chunks: false })
            .patch(['a'], { build: 'pool', pool: 'p', chunks: true })
        ),
        scan: mainImports('a', 'b'),
      })
    ).rejects.toThrow(
      `Packages 'a', 'b' are built in one bundle, '${sharedBundleOf('p', { build: 'pool', pool: 'p' }, 'browser')}', but set ` +
        'different chunks; set the same value on all of them.'
    );
  });

  const twoPackages = (
    shared: (h: ConfigHelpers) => FederationConfig['shared'],
    extra: Partial<FederationConfig> = {}
  ): Row => ({
    files: {
      ...app({ a: '^1.0.0', b: '^1.0.0' }),
      ...installed('a', '1.0.0'),
      ...installed('b', '1.0.0'),
    },
    config: exposing(shared, extra),
    scan: mainImports('a', 'b'),
  });

  intended('D68', 'an inherited and an explicit share scope build one pool bundle', async () => {
    const { projection, records } = built(
      await characterise(
        twoPackages(
          h =>
            h
              .fromPackageJson('package.json', AUTO)
              .patch(['a'], { shareScope: 'x', build: 'pool', pool: 'p' })
              .patch(['b'], { build: 'pool', pool: 'p' }),
          { shareScope: 'x' }
        )
      )
    );

    expect(Object.keys(projection.bundles)).toEqual([
      sharedBundleOf('p', { build: 'pool', pool: 'p' }, 'browser'),
    ]);
    expect(projection.shared['a']!.bundle).toBe(
      sharedBundleOf('p', { build: 'pool', pool: 'p' }, 'browser')
    );
    expect(projection.shared['b']!.bundle).toBe(
      sharedBundleOf('p', { build: 'pool', pool: 'p' }, 'browser')
    );
    expect(records.map(r => [r.packageName, r.shareScope, r.pool])).toEqual([
      ['a', 'x', 'p'],
      ['b', 'x', 'p'],
    ]);
  });

  intended('D69', 'pool members that differ in share scope throw', async () => {
    await expect(
      characterise(
        twoPackages(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['a'], { shareScope: 'x', build: 'pool', pool: 'p' })
            .patch(['b'], { build: 'pool', pool: 'p' })
        )
      )
    ).rejects.toThrow(
      `Packages 'a', 'b' are built in one bundle, '${sharedBundleOf('p', { build: 'pool', pool: 'p' }, 'browser')}', but set ` +
        'different shareScope; set the same value on all of them.'
    );
  });

  intended('D70', 'one pool label in two share scopes warns', async () => {
    const { projection } = built(
      await characterise(
        twoPackages(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['a'], { pool: 'p' })
            .patch(['b'], { pool: 'p', shareScope: 'x' })
        )
      )
    );

    expect(projection.warnings).toEqual([
      "Packages 'a', 'b' share pool 'p' but not a shareScope, so the runtime makes one pool per " +
        'scope. Give them one shareScope.',
    ]);
    expect(Object.keys(projection.bundles)).toEqual([
      sharedBundleOf('a', { build: 'package' }, 'browser'),
      sharedBundleOf('b', { build: 'package' }, 'browser'),
    ]);
  });

  intended('D71', 'a pool of one drops its own names from its bare imports', async () => {
    const { projection } = built(
      await characterise({
        files: {
          ...app({ a: '^1.0.0' }),
          ...installed(
            'a',
            '1.0.0',
            { exports: { '.': './index.js', './sub': './sub.js' } },
            { 'sub.js': 'export {};' }
          ),
        },
        config: exposing(h =>
          h.fromPackageJson('package.json', AUTO).patch(['a'], { build: 'pool', pool: 'p' })
        ),
        scan: mainImports('a', 'a/sub'),
      })
    );

    expect(Object.keys(projection.shared).sort()).toEqual(['a', 'a/sub']);
    expect(
      projection.bundles[sharedBundleOf('p', { build: 'pool', pool: 'p' }, 'browser')]!.externals
    ).not.toContain('a');
    expect(
      projection.bundles[sharedBundleOf('p', { build: 'pool', pool: 'p' }, 'browser')]!.externals
    ).not.toContain('a/sub');
  });

  intended('D72', 'two names that fold alike build in bundles of their own', async () => {
    const { projection } = built(
      await characterise({
        files: {
          ...app({ '@foo/bar': '^1.0.0', 'foo-bar': '^1.0.0' }),
          ...installed('@foo/bar', '1.0.0'),
          ...installed('foo-bar', '1.0.0'),
        },
        config: exposing(h =>
          h.fromPackageJson('package.json', AUTO).patch(['foo-bar'], { chunks: false })
        ),
        scan: mainImports('@foo/bar', 'foo-bar'),
      })
    );

    // The names as D74 renamed them.
    expect(projection.shared['@foo/bar']!.bundle).toBe('foo_bar-fbd62c8b');
    expect(projection.shared['foo-bar']!.bundle).toBe('foo_bar-ad1bb3c5');
    expect(projection.bundles['foo_bar-ad1bb3c5']!.chunks).toBe(false);
  });

  intended('D74', 'every bundle is named <segment>-<hash of its identity>', async () => {
    const row = (platform: 'browser' | 'node'): Row => ({
      files: {
        ...app({ a: '^1.0.0', b: '^1.0.0' }),
        ...installed('a', '1.0.0'),
        ...installed('b', '1.0.0'),
        'libs/ui/index.ts': 'export {};',
      },
      config: exposing(
        h =>
          h.fromPackageJson('package.json', AUTO).patch(['b'], { build: 'pool', pool: 'Vendor' }),
        {
          platform,
          sharedMappings: {
            packages: { '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts' } } },
          },
        }
      ),
      scan: {
        'src/main.ts': {
          'src/main.ts': { packages: ['a', 'b'], files: { 'libs/ui/index.ts': '@org/ui' } },
        },
      },
    });

    const browser = projected(await characterise(row('browser')));
    expect(Object.keys(browser.bundles)).toEqual([
      'a-28b6052e',
      'vendor-ffcd0001',
      'org_ui-f960b8f2',
    ]);

    // The platform is in the hash, so a node build caches apart; a mapping is built for the browser.
    const node = projected(await characterise(row('node')));
    expect(Object.keys(node.bundles)).toEqual([
      sharedBundleOf('a', { build: 'package' }, 'node'),
      sharedBundleOf('Vendor', { build: 'pool', pool: 'Vendor' }, 'node'),
      'org_ui-f960b8f2',
    ]);
    expect(sharedBundleOf('a', { build: 'package' }, 'node')).not.toBe('a-28b6052e');
  });

  intended('D27', 'one call with several files: the first declaring file wins', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app({ rxjs: '^7.8.0' }),
          'libs/a/package.json': JSON.stringify({
            name: 'lib-a',
            version: '1.0.0',
            dependencies: { rxjs: '~7.5.0', lodash: '^4.0.0' },
          }),
          ...installed('rxjs', '7.8.1'),
          ...installed('lodash', '4.17.21'),
        },
        config: exposing(h => h.fromPackageJson(['package.json', 'libs/a/package.json'], AUTO)),
        scan: mainImports('rxjs', 'lodash'),
      })
    );

    expect(projection.shared['rxjs']).toMatchObject({ requiredVersion: '^7.8.0' });
    expect(projection.shared['lodash']).toMatchObject({ requiredVersion: '^4.0.0' });
    expect(projection.warnings).toEqual([
      "'rxjs' is declared as '^7.8.0' in <ws>/package.json and as '~7.5.0' in " +
        '<ws>/libs/a/package.json; the first file that declares it wins.',
    ]);
  });

  snapshotRow('C7', 'a declared range per protocol', () => ({
    files: {
      ...app({
        cat: 'catalog:',
        ws: 'workspace:*',
        alias: 'npm:real@^1.0.0',
        local: 'file:../local',
      }),
      ...installed('cat', '2.1.0'),
      ...installed('ws', '0.3.0'),
      ...installed('real', '1.2.0', {}, {}, 'node_modules/alias'),
      ...installed('local', '5.0.0'),
    },
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan: mainImports('cat', 'ws', 'alias', 'local'),
  }));

  // The 4.x pair { version: '17.0.0', requiredVersion: '^17.0.0' } published version 17.3.5, the
  // installed one; the override is published as the record's version.
  intended('D63', 'requiredVersion: { version } is published as the version', async () => {
    const projection = projected(
      await characterise({
        files: { ...app({ core: '^17.0.0' }), ...installed('core', '17.3.5') },
        config: exposing(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .only(['core'])
            .override({
              core: {
                singleton: true,
                strictVersion: true,
                requiredVersion: { version: '17.0.0', range: '^' },
              },
            })
        ),
        scan: mainImports('core'),
      })
    );

    expect(projection.shared['core']).toMatchObject({
      version: '17.0.0',
      requiredVersion: '^17.0.0',
    });
  });

  // 4.x shared 'rxjs/operators' as its own entry.
  intended('D24', 'a subpath key throws, naming secondaries.include', async () => {
    const outcome = await characterise({
      files: { ...app({ rxjs: '^7.0.0' }), ...installed('rxjs', '7.8.1') },
      config: exposing(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .only(['rxjs'])
          .override({ rxjs: { ...AUTO }, 'rxjs/operators': { ...AUTO } })
      ),
      scan: mainImports('rxjs', 'rxjs/operators'),
    });

    expect(outcome).toMatchObject({
      throws: expect.stringContaining(
        "Use secondaries: { include: ['operators'] } on 'rxjs'. See " +
          'https://native-federation.com/docs/v5/migration#secondaries.'
      ),
    });
  });

  it('secondaries.include publishes an entry point nothing imports', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app({ rxjs: '^7.0.0' }),
          ...installed(
            'rxjs',
            '7.8.1',
            { exports: { '.': './index.js', './operators': './operators.js' } },
            { 'operators.js': 'export {};' }
          ),
        },
        config: exposing(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['rxjs'], { secondaries: { include: ['operators'] } })
        ),
        scan: mainImports('rxjs'),
      })
    );

    expect(projection.shared['rxjs/operators']).toMatchObject({
      entry: 'node_modules/rxjs/operators.js',
      version: '7.8.1',
    });
  });

  // A subpath key throws (D24), so entries of one package can no longer set different metadata;
  // a reached secondary takes its package's config.
  intended('D28', 'entries of one package publish one record with the package config', async () => {
    const outcome = await characterise({
      files: {
        ...app({ p: '^1.0.0' }),
        ...installed(
          'p',
          '1.0.0',
          { exports: { '.': './index.js', './sub': './sub.js' } },
          { 'sub.js': 'export {};' }
        ),
      },
      config: exposing(() => ({
        packages: { p: { singleton: true, strictVersion: true, requiredVersion: '^1.0.0' } },
      })),
      scan: mainImports('p', 'p/sub'),
    });
    if ('throws' in outcome) throw new Error(outcome.throws);

    const { records } = outcome;
    expect(
      records.map(record => [record.packageName, record.singleton, record.strictVersion])
    ).toEqual([['p', true, true]]);
    expect(Object.keys(records[0]!.entries)).toEqual(['p', 'p/sub']);
    expect(outcome.projection.warnings).toEqual([]);
  });

  const excludingMain = (exports: Record<string, string>, ...imports: string[]): Row => ({
    files: {
      ...app({ lib: '^1.0.0' }),
      ...installed('lib', '1.0.0', { exports }, { 'http.js': 'export {};' }),
    },
    config: exposing(h =>
      h.fromPackageJson('package.json', AUTO).patch(['lib'], { secondaries: { exclude: ['.'] } })
    ),
    scan: mainImports(...imports),
  });

  // 4.x had no exclude; before D48 'lib' was inlined into main.js and into lib/http's bundle.
  intended('D48', "exclude: ['.'] with the main entry reached keeps it bare", async () => {
    const outcome = await characterise(
      excludingMain({ '.': './index.js', './http': './http.js' }, 'lib', 'lib/http')
    );
    if ('throws' in outcome) throw new Error(outcome.throws);

    expect(outcome.bareImports).toEqual(['lib', 'lib/http']);
    expect(Object.keys(outcome.projection.shared)).toEqual(['lib/http']);
    expect(outcome.unpublished).toEqual({ lib: { reason: 'excluded', importer: 'src/main.ts' } });
  });

  // Before D48 the package left shared with its policy: nothing recorded, nothing bare.
  intended(
    'D48',
    'a reached package exclude leaves without an entry point stays bare',
    async () => {
      const outcome = await characterise(excludingMain({ '.': './index.js' }, 'lib'));
      if ('throws' in outcome) throw new Error(outcome.throws);

      expect(outcome.bareImports).toEqual(['lib']);
      expect(outcome.projection.shared).toEqual({});
      expect(outcome.unpublished).toEqual({ lib: { reason: 'excluded', importer: 'src/main.ts' } });
      expect(outcome.projection.warnings).toEqual([]);
    }
  );

  // Each keeps its own version and singleton: neither is an entry point of a package 'config'.
  intended('D47', 'two custom keys under one npm name publish two packages', async () => {
    const outcome = await characterise({
      files: { ...app({}), 'vendor/env.js': 'export {};', 'vendor/flags.js': 'export {};' },
      config: exposing(h =>
        h.fromPackageJson('package.json', AUTO).custom({
          'config/env': { entryPoint: 'vendor/env.js', version: '1.0.0' },
          'config/flags': { entryPoint: 'vendor/flags.js', version: '2.0.0', singleton: false },
        })
      ),
      scan: mainImports('config/env', 'config/flags'),
    });
    if ('throws' in outcome) throw new Error(outcome.throws);

    expect(
      outcome.records.map(record => [record.packageName, record.version, record.singleton])
    ).toEqual([
      ['config/env', '1.0.0', true],
      ['config/flags', '2.0.0', false],
    ]);
    expect(outcome.projection.warnings).toEqual([]);
  });

  // 4.x and the earlier prereleases published 'v1.4.2' as written, with the range '~1.4.0'.
  intended('D65', 'a custom entry publishes its version as semver normalizes it', async () => {
    const projection = projected(
      await characterise({
        files: { ...app({}), 'vendor/env.js': 'export {};' },
        config: exposing(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .custom({ 'config/env': { entryPoint: 'vendor/env.js', version: 'v1.4.2' } })
        ),
        scan: mainImports('config/env'),
      })
    );

    expect(projection.shared['config/env']).toMatchObject({
      version: '1.4.2',
      requiredVersion: '~1.4.0',
    });
  });

  const preloadedPool = (): Row => ({
    files: {
      ...app({ a: '^1.0.0', b: '^1.0.0', c: '^1.0.0' }),
      ...installed('a', '1.0.0'),
      ...installed('b', '1.0.0'),
      ...installed('c', '1.0.0'),
    },
    config: exposing(h =>
      h
        .fromPackageJson('package.json')
        .patch(['b', 'c'], { build: 'pool', pool: 'core', preload: true })
    ),
    scan: mainImports('a', 'b', 'c'),
  });

  // C8's warnings are D29 and D30, so a change to one edits only its own row.
  it('C8: fromPackageJson defaults give every package a bundle; a pool shares one', async () => {
    const { warnings, ...projection } = projected(await characterise(preloadedPool()));
    expect(warnings).toEqual([]);
    expect(projection).toMatchSnapshot();
  });

  intended('D29', 'C8, preload no longer warns that only entry files preload', async () => {
    const { warnings } = projected(await characterise(preloadedPool()));

    expect(warnings).not.toContainEqual(expect.stringContaining('entry files'));
  });

  intended(
    'D30',
    'C8, preload in a pool no longer warns that the whole bundle preloads',
    async () => {
      const { warnings } = projected(await characterise(preloadedPool()));

      expect(warnings).not.toContainEqual(expect.stringContaining('every package in it'));
    }
  );
});

// What a fromTsConfig chain selects and groups. Each paths key maps one library, each library sets
// no version, so the root package.json's 1.0.0 is every package's.
describe('characterisation: mapping selection', () => {
  const lib = (key: string) => `libs/${key.replace(/^@org\//, '').replace('*', 'x')}/index.ts`;
  const mapped = (
    paths: Record<string, string>,
    reached: Record<string, string>,
    sharedMappings: (h: ConfigHelpers) => FederationConfig['sharedMappings']
  ) =>
    characterise({
      files: {
        ...app(
          {},
          {
            'tsconfig.json': JSON.stringify({
              compilerOptions: {
                paths: Object.fromEntries(Object.entries(paths).map(([k, t]) => [k, [t]])),
              },
            }),
          }
        ),
        ...Object.fromEntries(
          [...Object.values(paths), ...Object.keys(reached)]
            .filter(file => !file.includes('*'))
            .map(file => [file, 'export {};'])
        ),
      },
      config: exposing(
        () => undefined,
        h => ({ sharedMappings: sharedMappings(h) })
      ),
      scan: { 'src/main.ts': { 'src/main.ts': { files: reached } } },
    });
  const packagesOf = (outcome: Outcome) => Object.fromEntries(built(outcome).mappingPackageOf);

  const twoExact = { '@org/a': lib('@org/a'), '@org/b': lib('@org/b') };
  const reachedBoth = { [lib('@org/a')]: '@org/a', [lib('@org/b')]: '@org/b' };

  it('two exact keys are two packages', async () => {
    const outcome = await mapped(twoExact, reachedBoth, h => h.fromTsConfig('tsconfig.json'));

    expect(packagesOf(outcome)).toEqual({ '@org/a': '@org/a', '@org/b': '@org/b' });
  });

  it('a reached expansion of a * key is a package of its own', async () => {
    const outcome = await mapped(
      { '@org/ui/*': 'libs/ui/*/index.ts' },
      { 'libs/ui/button/index.ts': '@org/ui/button' },
      h => h.fromTsConfig('tsconfig.json')
    );

    expect(packagesOf(outcome)).toEqual({ '@org/ui/button': '@org/ui/button' });
    expect(projected(outcome).mappings['@org/ui/button']).toMatchObject({
      path: 'libs/ui/button/index.ts',
    });
  });

  it('@org/ui and @org/ui/* are two keys, so two packages', async () => {
    const outcome = await mapped(
      { '@org/ui': 'libs/ui/index.ts', '@org/ui/*': 'libs/ui/*/index.ts' },
      { 'libs/ui/index.ts': '@org/ui', 'libs/ui/button/index.ts': '@org/ui/button' },
      h => h.fromTsConfig('tsconfig.json')
    );

    expect(packagesOf(outcome)).toEqual({
      '@org/ui': '@org/ui',
      '@org/ui/button': '@org/ui/button',
    });
  });

  // Each @org/ui/<x> stays its own package through the catch-all (mapping-packages.md, Limits).
  it('beside a catch-all, a reached @org/ui/internal is its own package', async () => {
    const outcome = await mapped(
      { '@org/ui': 'libs/ui/index.ts', '@org/*': 'libs/*/index.ts' },
      { 'libs/ui/index.ts': '@org/ui', 'libs/ui/internal/index.ts': '@org/ui/internal' },
      h => h.fromTsConfig('tsconfig.json')
    );

    expect(packagesOf(outcome)).toEqual({
      '@org/ui': '@org/ui',
      '@org/ui/internal': '@org/ui/internal',
    });
  });

  it("a '*' key is kept by .only(['*'])", async () => {
    const outcome = await mapped({ '*': 'libs/*/index.ts' }, { 'libs/kit/index.ts': 'kit' }, h =>
      h.fromTsConfig('tsconfig.json').only(['*'])
    );

    expect(packagesOf(outcome)).toEqual({ kit: 'kit' });
  });

  it('an outer .package written first keeps an inner one apart', async () => {
    const outcome = await mapped(
      { '@org/ui/a': lib('@org/ui/a'), '@org/ui/forms/b': lib('@org/ui/forms/b') },
      { [lib('@org/ui/a')]: '@org/ui/a', [lib('@org/ui/forms/b')]: '@org/ui/forms/b' },
      h => h.fromTsConfig('tsconfig.json').package('@org/ui').package('@org/ui/forms')
    );

    expect(packagesOf(outcome)).toEqual({
      '@org/ui/a': '@org/ui',
      '@org/ui/forms/b': '@org/ui/forms',
    });
  });

  // 4.x kept the longest .package prefix whatever the order; each .package starts from the base.
  intended('D14', 'an outer .package written later takes in an inner one', async () => {
    const outcome = await mapped(
      { '@org/ui/a': lib('@org/ui/a'), '@org/ui/forms/b': lib('@org/ui/forms/b') },
      { [lib('@org/ui/a')]: '@org/ui/a', [lib('@org/ui/forms/b')]: '@org/ui/forms/b' },
      h => h.fromTsConfig('tsconfig.json').package('@org/ui/forms').package('@org/ui')
    );

    expect(packagesOf(outcome)).toEqual({ '@org/ui/a': '@org/ui', '@org/ui/forms/b': '@org/ui' });
  });

  // 4.x: the first matching pattern won.
  intended('D14', 'two .patch calls of one name merge, the later winning', async () => {
    const outcome = await mapped(twoExact, reachedBoth, h =>
      h
        .fromTsConfig('tsconfig.json')
        .patch(['@org/a'], { strictVersion: false })
        .patch(['@org/a'], { singleton: false })
    );

    expect(projected(outcome).mappings['@org/a']).toMatchObject({
      singleton: false,
      strictVersion: false,
    });
  });

  // 4.x: '@org' matched no key, and of overlapping patterns the first won.
  it.each([
    ['the scope first', ['@org', '@org/a'], { '@org/a': true, '@org/b': false }],
    ['the key first', ['@org/a', '@org'], { '@org/a': false, '@org/b': false }],
  ] as const)(
    'D14: overlapping .patch names apply in call order, %s',
    async (_, order, singleton) => {
      expect(INTENDED_DIFFS.D14).toBeDefined();
      const values: Record<string, boolean> = { '@org': false, '@org/a': true };
      const outcome = await mapped(twoExact, reachedBoth, h =>
        order.reduce(
          (builder, name) => builder.patch([name], { singleton: values[name] }),
          h.fromTsConfig('tsconfig.json')
        )
      );

      const { mappings } = projected(outcome);
      expect({
        '@org/a': mappings['@org/a']?.singleton,
        '@org/b': mappings['@org/b']?.singleton,
      }).toEqual(singleton);
    }
  );

  // Names are keys, a `*` in them literal: 4.x selected the exact keys under it.
  intended('D34', ".only(['@org/*']) over exact keys is a typo", async () => {
    const outcome = await mapped(twoExact, reachedBoth, h =>
      h.fromTsConfig('tsconfig.json').only(['@org/*'])
    );

    expect(outcome).toMatchObject({
      throws:
        "fromTsConfig('tsconfig.json').only() names '@org/*', which no paths key in " +
        "<ws>/tsconfig.json yields. Fix the name, or add a paths key for it; a name covers the keys under it at '/', and a '*' in it is literal.",
    });
  });

  // 4.x selected nothing, with a warning.
  intended('D34', 'an .only name a * key yields throws, naming the exclude', async () => {
    const outcome = await mapped(
      { '@org/ui/*': 'libs/ui/*/index.ts' },
      { 'libs/ui/table/index.ts': '@org/ui/table' },
      h => h.fromTsConfig('tsconfig.json').only(['@org/ui/table'])
    );

    expect(outcome).toMatchObject({
      throws:
        "fromTsConfig('tsconfig.json').only() names '@org/ui/table', which is inside mapping " +
        "package '@org/ui/*'. Give the library a paths key of its own, or name '@org/ui/*'. " +
        'To leave it out: ' +
        ".patch(['@org/ui/*'], { secondaries: { exclude: ['@org/ui/table', '@org/ui/table/*'] } }).",
    });
  });

  // Before the .package the name is a key of its own, so call order keeps 4.x's outcome.
  it('an .only name before the .package that takes it in is a key', async () => {
    const outcome = await mapped(
      { '@org/ui/table': lib('@org/ui/table'), '@org/ui/form': lib('@org/ui/form') },
      { [lib('@org/ui/table')]: '@org/ui/table', [lib('@org/ui/form')]: '@org/ui/form' },
      h => h.fromTsConfig('tsconfig.json').only(['@org/ui/table']).package('@org/ui')
    );

    expect(packagesOf(outcome)).toEqual({ '@org/ui/table': '@org/ui' });
  });

  // 4.x accepted a name under a declared package, in any order.
  intended('D34', 'an .only name inside a .package throws', async () => {
    const outcome = await mapped(
      { '@org/ui/table': lib('@org/ui/table'), '@org/ui/form': lib('@org/ui/form') },
      { [lib('@org/ui/table')]: '@org/ui/table', [lib('@org/ui/form')]: '@org/ui/form' },
      h => h.fromTsConfig('tsconfig.json').package('@org/ui').only(['@org/ui/table'])
    );

    expect(outcome).toMatchObject({
      throws: expect.stringContaining(
        "only() names '@org/ui/table', which is inside mapping package '@org/ui'"
      ),
    });
  });

  // 4.x unioned them.
  intended('D44', 'two .only calls of mapping names narrow, here to nothing', async () => {
    const outcome = await mapped(twoExact, reachedBoth, h =>
      h.fromTsConfig('tsconfig.json').only(['@org/a']).only(['@org/b'])
    );

    expect(packagesOf(outcome)).toEqual({});
  });

  // 4.x warned and shared the rest.
  intended('D45', 'an .only mapping name no paths key matches throws', async () => {
    const outcome = await mapped(twoExact, reachedBoth, h =>
      h.fromTsConfig('tsconfig.json').only(['@org/a', '@org/nope'])
    );

    expect(outcome).toMatchObject({
      throws:
        "fromTsConfig('tsconfig.json').only() names '@org/nope', which no paths key in " +
        "<ws>/tsconfig.json yields. Fix the name, or add a paths key for it; a name covers the keys under it at '/', and a '*' in it is literal.",
    });
  });

  // 4.x warned that it covered no tsconfig paths key.
  intended('D45', 'a .package that covers no paths key throws', async () => {
    const outcome = await mapped(twoExact, reachedBoth, h =>
      h.fromTsConfig('tsconfig.json').package('@org/nope')
    );

    expect(outcome).toMatchObject({
      throws:
        "fromTsConfig('tsconfig.json').package() names '@org/nope', which no paths key in " +
        "<ws>/tsconfig.json yields. Fix the name, or add a paths key for it; a name covers the keys under it at '/', and a '*' in it is literal.",
    });
  });
});

describe('characterisation: mapping publishing', () => {
  // `paths`: key -> its one target; `files`: workspace files, each an empty module; `scan`: file ->
  // what it imports, so the canned walk reaches each file named under 'src/main.ts'.
  const publishing = (
    paths: Record<string, string>,
    files: string[],
    sharedMappings: (h: ConfigHelpers) => FederationConfig['sharedMappings'],
    {
      scan = {},
      shared,
      exposes = true,
      extra = {},
    }: {
      scan?: Record<string, { files?: Record<string, string>; packages?: string[] }>;
      shared?: (h: ConfigHelpers) => FederationConfig['shared'];
      exposes?: boolean;
      extra?: Files;
    } = {}
  ): Row => ({
    files: {
      ...app(
        { a: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({
            compilerOptions: {
              paths: Object.fromEntries(Object.entries(paths).map(([k, t]) => [k, [t]])),
            },
          }),
        }
      ),
      ...installed('a', '1.0.0'),
      ...Object.fromEntries(files.map(file => [file, 'export {};'])),
      ...extra,
    },
    config: h => ({
      name: 'shell',
      ...(exposes && { exposes: { './Main': './src/main.ts' } }),
      shared: shared?.(h),
      sharedMappings: sharedMappings(h),
    }),
    scan: { 'src/main.ts': { 'src/main.ts': {}, ...scan } },
  });
  const keysOf = (outcome: Outcome) => Object.keys(projected(outcome).mappings).sort();
  const packagesOf = (outcome: Outcome) => Object.fromEntries(built(outcome).mappingPackageOf);

  // Seeds: what an entry published unreached imports. 4.x and the interim never walked it.
  intended(
    'D49',
    'an included mapping nothing reaches is walked, so a package only it imports is shared',
    async () => {
      const outcome = await characterise(
        publishing(
          { '@org/ui': 'libs/ui/index.ts' },
          ['libs/ui/index.ts'],
          h =>
            h
              .fromTsConfig('tsconfig.json')
              .patch(['@org/ui'], { secondaries: { include: ['@org/ui'] } }),
          {
            scan: { 'libs/ui/index.ts': { packages: ['a'] } },
            shared: h => h.fromPackageJson('package.json', AUTO),
          }
        )
      );

      expect(keysOf(outcome)).toEqual(['@org/ui']);
      expect(Object.keys(projected(outcome).shared)).toEqual(['a']);
    }
  );

  // 4.x threw: the no-seed check counted only exposes and entryPoints.
  intended('D49', 'a host with nothing exposed and only an included mapping builds', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/ui': 'libs/ui/index.ts', '@org/data': 'libs/data/index.ts' },
        ['libs/ui/index.ts', 'libs/data/index.ts'],
        h =>
          h
            .fromTsConfig('tsconfig.json')
            .patch(['@org/ui'], { secondaries: { include: ['@org/ui'] } }),
        {
          exposes: false,
          scan: { 'libs/ui/index.ts': { files: { 'libs/data/index.ts': '@org/data' } } },
        }
      )
    );

    expect(keysOf(outcome)).toEqual(['@org/data', '@org/ui']);
  });

  intended(
    'D49',
    'a host with nothing exposed and only a shared entry included builds',
    async () => {
      const outcome = await characterise(
        publishing(
          { '@org/ui': 'libs/ui/index.ts' },
          ['libs/ui/index.ts'],
          h => h.fromTsConfig('tsconfig.json'),
          {
            exposes: false,
            shared: h =>
              h
                .fromPackageJson('package.json', AUTO)
                .patch(['a'], { secondaries: { include: ['.'] } }),
          }
        )
      );

      expect(Object.keys(projected(outcome).shared)).toEqual(['a']);
      expect(keysOf(outcome)).toEqual([]);
    }
  );

  // A published entry that imports another mapping by name needs it published (core#135).
  intended(
    'D49',
    'prune: false publishes a group whole, and what its unreached entries import',
    async () => {
      const outcome = await characterise(
        publishing(
          {
            '@org/ui/a': 'libs/ui/a/index.ts',
            '@org/ui/b': 'libs/ui/b/index.ts',
            '@org/data': 'libs/data/index.ts',
          },
          ['libs/ui/a/index.ts', 'libs/ui/b/index.ts', 'libs/data/index.ts'],
          h =>
            h.fromTsConfig('tsconfig.json').package('@org/ui', { secondaries: { prune: false } }),
          {
            scan: {
              'src/main.ts': { files: { 'libs/ui/a/index.ts': '@org/ui/a' } },
              'libs/ui/b/index.ts': { files: { 'libs/data/index.ts': '@org/data' } },
            },
          }
        )
      );

      expect(keysOf(outcome)).toEqual(['@org/data', '@org/ui/a', '@org/ui/b']);
    }
  );

  // Each round walks what the last one published: x/b, then y/b, which imports x/b again.
  intended(
    'D49',
    'prune: false groups that import each other end, publishing both whole',
    async () => {
      const lib = (name: string) => `libs/${name}/index.ts`;
      const outcome = await characterise(
        publishing(
          Object.fromEntries(['x/a', 'x/b', 'y/a', 'y/b'].map(n => [`@org/${n}`, lib(n)])),
          ['x/a', 'x/b', 'y/a', 'y/b'].map(lib),
          h =>
            h
              .fromTsConfig('tsconfig.json')
              .package('@org/x', { secondaries: { prune: false } })
              .package('@org/y', { secondaries: { prune: false } }),
          {
            scan: {
              'src/main.ts': { files: { [lib('x/a')]: '@org/x/a' } },
              [lib('x/b')]: { files: { [lib('y/a')]: '@org/y/a' } },
              [lib('y/b')]: { files: { [lib('x/b')]: '@org/x/b' } },
            },
          }
        )
      );

      expect(packagesOf(outcome)).toEqual({
        '@org/x/a': '@org/x',
        '@org/x/b': '@org/x',
        '@org/y/a': '@org/y',
        '@org/y/b': '@org/y',
      });
    }
  );

  it('a host with nothing exposed and nothing published unreached throws', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/ui': 'libs/ui/index.ts' },
        ['libs/ui/index.ts'],
        h => h.fromTsConfig('tsconfig.json'),
        { exposes: false }
      )
    );

    expect(outcome).toMatchObject({
      throws:
        'No file to find the used shared packages from: expose a module in the federation ' +
        'config, pass the adapter option `entryPoints`, or list an entry in ' +
        '`secondaries.include`.',
    });
  });

  // 4.x and the interim warned and pruned it: a * entry was kept only with glob.
  intended('D35', 'a literal include on a * key publishes that match unreached', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/ui/*': 'libs/ui/*/index.ts' },
        ['libs/ui/icons/home/index.ts', 'libs/ui/card/index.ts'],
        h =>
          h
            .fromTsConfig('tsconfig.json')
            .patch(['@org/ui/*'], { secondaries: { include: ['@org/ui/icons/home'] } })
      )
    );

    expect(keysOf(outcome)).toEqual(['@org/ui/icons/home']);
    expect(projected(outcome).warnings).toEqual([]);
  });

  // S06-R1: a * include filters what is listed or reached, and lists nothing. The interim warned.
  intended('D35', 'a * include without glob keeps the reached matches, silently', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/ui/*': 'libs/ui/*/index.ts' },
        ['libs/ui/button/index.ts', 'libs/ui/card/index.ts'],
        h =>
          h
            .fromTsConfig('tsconfig.json')
            .patch(['@org/ui/*'], { secondaries: { include: ['@org/ui/*'] } }),
        { scan: { 'src/main.ts': { files: { 'libs/ui/button/index.ts': '@org/ui/button' } } } }
      )
    );

    expect(keysOf(outcome)).toEqual(['@org/ui/button']);
    expect(projected(outcome).warnings).toEqual([]);
  });

  // D40's old fixture: '@org/*' lists '@org/ui/src/button', which '@org/ui/*' owns and maps to
  // libs/ui/src/src/button. TypeScript never resolves it there; the interim kept the glob's file,
  // which then had two names.
  intended(
    'D35',
    'a glob match whose owning entry names no file is dropped, silently',
    async () => {
      const outcome = await characterise(
        publishing(
          { '@org/ui/*': 'libs/ui/src/*', '@org/*': 'libs/*' },
          ['libs/ui/src/button.ts'],
          h =>
            h.fromTsConfig('tsconfig.json').patch(['@org/ui/*', '@org/*'], {
              secondaries: { glob: true, include: ['@org/ui/*', '@org/*'] },
            }),
          { scan: { 'src/main.ts': { files: { 'libs/ui/src/button.ts': '@org/ui/button' } } } }
        )
      );

      expect(projected(outcome).mappings).toEqual({
        '@org/ui/button': expect.objectContaining({ path: 'libs/ui/src/button.ts' }),
      });
      expect(projected(outcome).warnings).toEqual([]);
    }
  );

  describe('a * package and a group list by one rule', () => {
    const features = { '@ui/feature-*': 'libs/feature-*/index.ts' };
    const featureFiles = ['libs/feature-a/index.ts', 'libs/feature-b/index.ts'];
    const reachedA = {
      scan: { 'src/main.ts': { files: { 'libs/feature-a/index.ts': '@ui/feature-a' } } },
    };
    const patched = (secondaries: Record<string, unknown>) => (h: ConfigHelpers) =>
      h.fromTsConfig('tsconfig.json').patch(['@ui/feature-*'], { secondaries });

    it.each([
      ['glob alone', { glob: true }],
      ['prune: false', { prune: false }],
      ['glob and prune: false', { glob: true, prune: false }],
    ])('%s publishes only the reached match of a * package', async (_, secondaries) => {
      const outcome = await characterise(
        publishing(features, featureFiles, patched(secondaries), reachedA)
      );

      expect(keysOf(outcome)).toEqual(['@ui/feature-a']);
    });

    intended('D35', 'glob with its own key included publishes every match unreached', async () => {
      const outcome = await characterise(
        publishing(
          features,
          featureFiles,
          patched({ glob: true, include: ['@ui/feature-*'] }),
          reachedA
        )
      );

      expect(packagesOf(outcome)).toEqual({
        '@ui/feature-a': '@ui/feature-a',
        '@ui/feature-b': '@ui/feature-b',
      });
    });

    const group = { '@org/ui': 'libs/ui/index.ts', '@org/ui/*': 'libs/ui/*/index.ts' };
    const groupFiles = ['libs/ui/index.ts', 'libs/ui/button/index.ts', 'libs/ui/card/index.ts'];
    const reachedButton = {
      scan: { 'src/main.ts': { files: { 'libs/ui/button/index.ts': '@org/ui/button' } } },
    };

    intended(
      'D35',
      'a group with glob and prune: false publishes every match once one is reached',
      async () => {
        const outcome = await characterise(
          publishing(
            group,
            groupFiles,
            h =>
              h
                .fromTsConfig('tsconfig.json')
                .package('@org/ui', { secondaries: { glob: true, prune: false } }),
            reachedButton
          )
        );

        expect(packagesOf(outcome)).toEqual({
          '@org/ui': '@org/ui',
          '@org/ui/button': '@org/ui',
          '@org/ui/card': '@org/ui',
        });
      }
    );

    it('a group with prune: false and no glob publishes its literal entries and what is reached', async () => {
      const outcome = await characterise(
        publishing(
          group,
          groupFiles,
          h =>
            h.fromTsConfig('tsconfig.json').package('@org/ui', { secondaries: { prune: false } }),
          reachedButton
        )
      );

      expect(keysOf(outcome)).toEqual(['@org/ui', '@org/ui/button']);
    });

    // Review A1: exclude runs before roots are taken, so an excluded match is never a seed.
    it('a group with prune: false neither publishes nor walks an excluded match', async () => {
      const outcome = await characterise(
        publishing(
          group,
          [...groupFiles, 'libs/ui/legacy/index.ts'],
          h =>
            h.fromTsConfig('tsconfig.json').package('@org/ui', {
              secondaries: { glob: true, prune: false, exclude: ['@org/ui/legacy'] },
            }),
          {
            scan: {
              ...reachedButton.scan,
              'libs/ui/legacy/index.ts': { packages: ['a'] },
            },
            shared: h => h.fromPackageJson('package.json', AUTO),
          }
        )
      );

      expect(keysOf(outcome)).toEqual(['@org/ui', '@org/ui/button', '@org/ui/card']);
      expect(Object.keys(projected(outcome).shared)).toEqual([]);
    });

    // Excluded, the import is the navigator's: the walk's guard counts no name for its file, so
    // the group is not reached.
    it('a group with prune: false reached only through an excluded match publishes nothing', async () => {
      const outcome = await characterise(
        publishing(
          group,
          [...groupFiles, 'libs/ui/legacy/index.ts'],
          h =>
            h.fromTsConfig('tsconfig.json').package('@org/ui', {
              secondaries: { glob: true, prune: false, exclude: ['@org/ui/legacy'] },
            }),
          {
            scan: {
              'src/main.ts': { files: { 'libs/ui/legacy/index.ts': '@org/ui/legacy' } },
            },
          }
        )
      );

      expect(keysOf(outcome)).toEqual([]);
    });

    it('a group with prune: false and nothing reached publishes nothing', async () => {
      const outcome = await characterise(
        publishing(group, groupFiles, h =>
          h
            .fromTsConfig('tsconfig.json')
            .package('@org/ui', { secondaries: { glob: true, prune: false } })
        )
      );

      expect(keysOf(outcome)).toEqual([]);
    });
  });

  intended('D35', 'a * include narrows what glob lists on a catch-all', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/*': 'libs/*/index.ts' },
        ['libs/feature-a/index.ts', 'libs/feature-b/index.ts', 'libs/util/index.ts'],
        h =>
          h
            .fromTsConfig('tsconfig.json')
            .patch(['@org/*'], { secondaries: { glob: true, include: ['@org/feature-*'] } })
      )
    );

    expect(keysOf(outcome)).toEqual(['@org/feature-a', '@org/feature-b']);
  });

  // A barrel-less '@org/ui/*' has no literal key to include; the pattern takes every match.
  intended(
    'D35',
    'glob with the * key included publishes a barrel-less library whole',
    async () => {
      const outcome = await characterise(
        publishing(
          { '@org/ui/*': 'libs/ui/*/index.ts' },
          ['libs/ui/button/index.ts', 'libs/ui/card/index.ts'],
          h =>
            h
              .fromTsConfig('tsconfig.json')
              .patch(['@org/ui/*'], { secondaries: { glob: true, include: ['@org/ui/*'] } })
        )
      );

      expect(keysOf(outcome)).toEqual(['@org/ui/button', '@org/ui/card']);
      expect(projected(outcome).warnings).toEqual([]);
    }
  );

  it('an exact key in its own include is published unreached', async () => {
    const outcome = await characterise(
      publishing({ '~app/utils': 'libs/utils/index.ts' }, ['libs/utils/index.ts'], h =>
        h
          .fromTsConfig('tsconfig.json')
          .patch(['~app/utils'], { secondaries: { include: ['~app/utils'] } })
      )
    );

    expect(keysOf(outcome)).toEqual(['~app/utils']);
  });

  it('exclude wins over include and over the walk', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/ui': 'libs/ui/index.ts' },
        ['libs/ui/index.ts'],
        h =>
          h.fromTsConfig('tsconfig.json').patch(['@org/ui'], {
            secondaries: { include: ['@org/ui'], exclude: ['@org/ui'] },
          }),
        { scan: { 'src/main.ts': { files: { 'libs/ui/index.ts': '@org/ui' } } } }
      )
    );

    expect(keysOf(outcome)).toEqual([]);
  });

  // S06-R6
  it('an include an exclude matches is not resolved', async () => {
    const outcome = await characterise(
      publishing({ '@org/ui/*': 'libs/ui/*/index.ts' }, ['libs/ui/a/index.ts'], h =>
        h.fromTsConfig('tsconfig.json').patch(['@org/ui/*'], {
          secondaries: { include: ['@org/ui/gone'], exclude: ['@org/ui/gone'] },
        })
      )
    );

    expect(keysOf(outcome)).toEqual([]);
  });

  // C2: a base include is copied onto every package; the recipe is .patch([pkg]).
  intended('D35', 'a base literal include throws in a package that cannot yield it', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/ui': 'libs/ui/index.ts', '@org/data': 'libs/data/index.ts' },
        ['libs/ui/index.ts', 'libs/data/index.ts'],
        h => h.fromTsConfig('tsconfig.json', { secondaries: { include: ['@org/ui'] } })
      )
    );

    expect(outcome).toMatchObject({
      throws: "Could not resolve '@org/ui' in mapping package '@org/data'.",
    });
  });

  intended('D35', 'a literal include nothing resolves throws', async () => {
    const outcome = await characterise(
      publishing({ '@org/ui/*': 'libs/ui/*/index.ts' }, ['libs/ui/a/index.ts'], h =>
        h
          .fromTsConfig('tsconfig.json')
          .patch(['@org/ui/*'], { secondaries: { include: ['@org/ui/nope'] } })
      )
    );

    expect(outcome).toMatchObject({
      throws: "Could not resolve '@org/ui/nope' in mapping package '@org/ui/*'.",
    });
  });

  // 4.x, with keepAll and resolveGlob, warned that the wildcard matched no files.
  intended('D35', 'a glob over a * entry that lists no entry point throws', async () => {
    const outcome = await characterise(
      publishing({ '@org/ui/*': 'libs/ui/*/index.ts' }, [], h =>
        h.fromTsConfig('tsconfig.json').patch(['@org/ui/*'], { secondaries: { glob: true } })
      )
    );

    expect(outcome).toMatchObject({
      throws:
        "'@org/ui/*' in mapping package '@org/ui/*' lists no entry point: glob found no module " +
        'its path names, or only non-barrel files. Give the library an index file, ' +
        "or drop glob from '@org/ui/*'.",
    });
  });

  // 4.x published the literal '@org/*', which no import matches.
  intended('D59', 'a * key whose path has no * throws, naming an exact key', async () => {
    const outcome = await characterise(
      publishing(
        { '@org/*': 'libs/all.ts' },
        ['libs/all.ts'],
        h => h.fromTsConfig('tsconfig.json'),
        {
          scan: { 'src/main.ts': { files: { 'libs/all.ts': '@org/foo' } } },
        }
      )
    );

    expect(outcome).toMatchObject({
      throws:
        "Shared mapping package '@org/*' maps the pattern '@org/*' to one file, 'libs/all.ts', " +
        "for every name it matches. Give the file a key without '*', or leave the pattern out " +
        "with fromTsConfig(...).skip(['@org/*']).",
    });
  });

  // The D59 message's own way out.
  intended(
    'D59',
    "a * key whose path has no * builds once .skip(['@org/*']) leaves it out",
    async () => {
      const outcome = await characterise(
        publishing(
          { '@org/*': 'libs/all.ts' },
          ['libs/all.ts'],
          h => h.fromTsConfig('tsconfig.json').skip(['@org/*']),
          { scan: { 'src/main.ts': { files: { 'libs/all.ts': '@org/foo' } } } }
        )
      );

      expect(keysOf(outcome)).toEqual([]);
    }
  );
});

// A library both a mapping and a shared package (SM5): the mapping takes it.
describe('characterisation: mapping overlap', () => {
  // Each lib in `libs` is a workspace library under `paths` and also installed, declared
  // `workspace:*`. src/main.ts imports `imports` and `b`; the installed `b` imports each lib, and a
  // package walk has no aliases, so it reaches the built copy while src/main.ts reaches the source.
  const overlapping = (
    paths: Record<string, string>,
    {
      shared = h => h.fromPackageJson('package.json', AUTO),
      sharedMappings = h => h.fromTsConfig('tsconfig.json'),
      libs = ['@org/sdk'],
      imports = libs,
      files = Object.values(paths).filter(file => !file.includes('*')),
      scan = {},
      externals,
      extra = {},
    }: {
      shared?: (h: ConfigHelpers) => FederationConfig['shared'];
      sharedMappings?: (h: ConfigHelpers) => FederationConfig['sharedMappings'];
      libs?: string[];
      imports?: string[];
      files?: string[];
      scan?: Record<string, { files?: Record<string, string>; packages?: string[] }>;
      externals?: string[];
      extra?: Files;
    } = {}
  ): Row => ({
    files: {
      ...app(
        { ...Object.fromEntries(libs.map(lib => [lib, 'workspace:*'])), b: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({
            compilerOptions: {
              paths: Object.fromEntries(Object.entries(paths).map(([k, t]) => [k, [t]])),
            },
          }),
        }
      ),
      ...Object.assign({}, ...libs.map(lib => installed(lib, '2.0.0'))),
      ...installed(
        'b',
        '1.0.0',
        {},
        { 'index.js': libs.map(lib => `import '${lib}';`).join('\n') }
      ),
      ...Object.fromEntries(files.map(file => [file, 'export {};'])),
      ...extra,
    },
    config: h => ({
      name: 'shell',
      exposes: { './Main': './src/main.ts' },
      shared: shared(h),
      sharedMappings: sharedMappings(h),
      ...(externals && { externals }),
    }),
    scan: {
      'src/main.ts': {
        ...scan,
        'src/main.ts': { packages: [...imports, 'b'], ...scan['src/main.ts'] },
      },
    },
  });
  const published = (outcome: Outcome) => ({
    shared: Object.keys(projected(outcome).shared).sort(),
    mappings: Object.keys(projected(outcome).mappings).sort(),
  });
  const SDK = { '@org/sdk': 'libs/sdk/index.ts' };
  const taken = (name: string, leaveOut = `fromPackageJson(...).skip(['${name}'])`) =>
    `'${name}' is both a shared mapping and a shared package, so it is built from source as a ` +
    `mapping. Remove it from shared (${leaveOut}) to silence this.`;

  // Every form that names a shared package names the lib. 4.x published both.
  const forms: [string, (h: ConfigHelpers) => FederationConfig['shared'], string?][] = [
    ['an implicit dependency', h => h.fromPackageJson('package.json', AUTO)],
    ['.only', h => h.fromPackageJson('package.json', AUTO).only(['@org/sdk', 'b'])],
    [
      '.patch',
      h => h.fromPackageJson('package.json', AUTO).patch(['@org/sdk'], { singleton: false }),
    ],
    ['.override', h => h.fromPackageJson('package.json', AUTO).override({ '@org/sdk': AUTO })],
    [
      'a custom key',
      h =>
        h
          .fromPackageJson('package.json', AUTO)
          .skip(['@org/sdk'])
          .custom({
            '@org/sdk': { entryPoint: 'node_modules/@org/sdk/index.js', version: '2.0.0' },
          }),
      // `.skip()` never removes a custom key.
      'its .custom() key',
    ],
  ];
  for (const [form, shared, leaveOut] of forms) {
    intended('D50', `a workspace:* lib also aliased, as ${form}, is the mapping's`, async () => {
      const outcome = await characterise(overlapping(SDK, { shared }));

      expect(published(outcome)).toEqual({ shared: ['b'], mappings: ['@org/sdk'] });
      expect(projected(outcome).warnings).toEqual([taken('@org/sdk', leaveOut)]);
    });
  }

  // A pruned mapping takes nothing: the shared copy stays, so the lib is still published once.
  it.each([
    [
      'an include',
      {
        shared: (h: ConfigHelpers) =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['@org/sdk'], { secondaries: { include: ['.'] } }),
      },
    ],
    ['an installed package importing it', {}],
  ])('a mapping nothing imports leaves the lib shared, kept by %s, silently', async (_how, row) => {
    const outcome = await characterise(
      overlapping({ ...SDK, '@org/ui': 'libs/ui/index.ts' }, { ...row, imports: ['@org/ui'] })
    );

    expect(published(outcome)).toEqual({ shared: ['@org/sdk', 'b'], mappings: ['@org/ui'] });
    expect(projected(outcome).warnings).toEqual([]);
  });

  intended('D50', 'once source imports the lib, the mapping takes it from an include', async () => {
    const outcome = await characterise(
      overlapping(SDK, {
        shared: h =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['@org/sdk'], { secondaries: { include: ['.'] } }),
      })
    );

    expect(published(outcome)).toEqual({ shared: ['b'], mappings: ['@org/sdk'] });
    expect(projected(outcome).warnings).toEqual([taken('@org/sdk')]);
  });

  it('fromPackageJson(...).skip() of the lib silences it', async () => {
    const outcome = await characterise(
      overlapping(SDK, { shared: h => h.fromPackageJson('package.json', AUTO).skip(['@org/sdk']) })
    );

    expect(published(outcome)).toEqual({ shared: ['b'], mappings: ['@org/sdk'] });
    expect(projected(outcome).warnings).toEqual([]);
  });

  // A Limit: the mapping takes the whole package, so a subpath no mapping names is published by
  // nothing. The mapping's name still covers it in bareImports, so the subpath stays bare and
  // strictImports fails the full build. A '@org/sdk/*' paths key maps it; since only the installed
  // b imports it here, an include on that key publishes it too.
  intended('D50', 'a subpath of a lib the mapping takes stays bare and unpublished', async () => {
    const outcome = await characterise(
      overlapping(SDK, {
        extra: {
          ...installed(
            '@org/sdk',
            '2.0.0',
            {
              exports: { '.': './index.js', './internal': './internal.js' },
            },
            { 'internal.js': 'export {};' }
          ),
          'node_modules/b/index.js': "import '@org/sdk/internal';",
        },
      })
    );

    expect(published(outcome)).toEqual({ shared: ['b'], mappings: ['@org/sdk'] });
    expect(built(outcome).records.flatMap(r => Object.keys(r.entries))).not.toContain(
      '@org/sdk/internal'
    );
    expect(built(outcome).bareImports).toContain('@org/sdk');
  });

  // A paths key on a subpath of an installed package takes only that entry point; the warning
  // names the exclude that silences it.
  const subpathKey = (shared: (h: ConfigHelpers) => FederationConfig['shared']) =>
    overlapping(
      { '@org/x/y': 'libs/x/y/index.ts' },
      {
        shared,
        libs: [],
        imports: ['@org/x/y'],
        extra: {
          ...installed(
            '@org/x',
            '2.0.0',
            { exports: { '.': './index.js', './y': './y.js' } },
            { 'y.js': 'export {};' }
          ),
          'package.json': JSON.stringify({
            name: 'shell',
            version: '1.0.0',
            dependencies: { '@org/x': 'workspace:*', b: '^1.0.0' },
          }),
          'node_modules/b/index.js': "import '@org/x';\nimport '@org/x/y';",
        },
      }
    );

  intended('D50', 'a mapped subpath of a shared package names an exclude', async () => {
    const outcome = await characterise(subpathKey(h => h.fromPackageJson('package.json', AUTO)));

    expect(
      built(outcome)
        .records.flatMap(r => Object.keys(r.entries))
        .sort()
    ).toEqual(['@org/x', 'b']);
    expect(published(outcome).mappings).toEqual(['@org/x/y']);
    expect(projected(outcome).warnings).toEqual([
      taken('@org/x/y', "secondaries: { exclude: ['y'] } on '@org/x'"),
    ]);
  });

  it('the exclude it names silences it', async () => {
    const outcome = await characterise(
      subpathKey(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .patch(['@org/x'], { secondaries: { exclude: ['y'] } })
      )
    );

    expect(
      built(outcome)
        .records.flatMap(r => Object.keys(r.entries))
        .sort()
    ).toEqual(['@org/x', 'b']);
    expect(published(outcome).mappings).toEqual(['@org/x/y']);
    expect(projected(outcome).warnings).toEqual([]);
  });

  // The canned scan resolves the unmapped bare specifier to the install; a real navigator follows
  // the tsconfig alias to source (the S06-3 Limit in shared-mappings.md).
  it('a lib the mappings skip stays shared, silently', async () => {
    const outcome = await characterise(
      overlapping(
        { ...SDK, '@org/ui': 'libs/ui/index.ts' },
        {
          sharedMappings: h => h.fromTsConfig('tsconfig.json').skip(['@org/sdk']),
          imports: ['@org/sdk', '@org/ui'],
        }
      )
    );

    expect(published(outcome)).toEqual({ shared: ['@org/sdk', 'b'], mappings: ['@org/ui'] });
    expect(projected(outcome).warnings).toEqual([]);
  });

  // The walk leaves an excluded name to the navigator; the canned scan has it resolve the bare
  // specifier to the install.
  it.each([
    ['reached', {}],
    ['listed by glob', { glob: true }],
  ])('a %s match its package excludes stays shared, silently', async (_how, secondaries) => {
    const outcome = await characterise(
      overlapping(
        { '@org/*': 'libs/*/index.ts' },
        {
          sharedMappings: h =>
            h.fromTsConfig('tsconfig.json').patch(['@org/*'], {
              secondaries: { ...secondaries, exclude: ['@org/sdk', '@org/sdk/*'] },
            }),
          imports: ['@org/sdk', '@org/ui'],
          files: ['libs/sdk/index.ts', 'libs/ui/index.ts'],
        }
      )
    );

    expect(published(outcome)).toEqual({ shared: ['@org/sdk', 'b'], mappings: ['@org/ui'] });
    expect(projected(outcome).warnings).toEqual([]);
  });

  it('a lib also external gets only the externals warning', async () => {
    const outcome = await characterise(overlapping(SDK, { externals: ['@org/sdk'] }));

    expect(published(outcome)).toEqual({ shared: ['b'], mappings: [] });
    expect(projected(outcome).warnings.filter(w => w.includes('both a shared mapping'))).toEqual(
      []
    );
    expect(projected(outcome).warnings).toContain(
      "'@org/sdk' is declared in shared but matches the external '@org/sdk'; externals win, so it is not built or published. To silence this, leave '@org/sdk' out of shared, e.g. with fromPackageJson(...).skip(['@org/sdk'])."
    );
  });

  // A mapping's package overlaps too, for an exact key and for a reached match of a `*` key.
  it.each([
    ['an exact key', { '@org/ui/button': 'libs/ui/button/index.ts' }],
    ['a reached match', { '@org/ui/*': 'libs/ui/*/index.ts' }],
  ])(
    "D50: a shared package a mapping's .package names, as %s, is the mapping's",
    async (_how, paths) => {
      expect(INTENDED_DIFFS.D50).toBeDefined();
      const outcome = await characterise(
        overlapping(paths, {
          sharedMappings: h => h.fromTsConfig('tsconfig.json').package('@org/ui'),
          libs: ['@org/ui'],
          imports: ['@org/ui/button'],
          files: ['libs/ui/button/index.ts'],
        })
      );

      expect(published(outcome)).toEqual({ shared: ['b'], mappings: ['@org/ui/button'] });
      expect(projected(outcome).warnings).toEqual([taken('@org/ui')]);
    }
  );

  // The path names no libs/sdk, so the walk resolves @org/sdk to the install.
  it("a '@org/*' key with no file for an installed lib leaves it shared, silently", async () => {
    const outcome = await characterise(
      overlapping(
        { '@org/*': 'libs/*/index.ts' },
        { imports: ['@org/sdk', '@org/ui'], files: ['libs/ui/index.ts'] }
      )
    );

    expect(published(outcome)).toEqual({ shared: ['@org/sdk', 'b'], mappings: ['@org/ui'] });
    expect(projected(outcome).warnings).toEqual([]);
  });

  // review §4.13: one config through selection, secondaries, versions and the overlap.
  describe('end to end', () => {
    const paths = {
      '@org/ui/*': 'libs/ui/*/index.ts',
      '@org/auth': 'libs/auth/index.ts',
      '@org/data/core': 'libs/data/core/index.ts',
      '@org/data/http': 'libs/data/http/index.ts',
    };
    const files = ['button', 'legacy', 'icons']
      .map(lib => `libs/ui/${lib}/index.ts`)
      .concat('libs/auth/index.ts', 'libs/data/core/index.ts', 'libs/data/http/index.ts');
    const endToEnd = (
      sharedMappings: (h: ConfigHelpers) => FederationConfig['sharedMappings'],
      extra: Files = {}
    ) =>
      overlapping(paths, {
        sharedMappings,
        libs: ['@org/auth'],
        imports: ['@org/ui/button', '@org/auth', '@org/data/core'],
        files,
        // The navigator resolves the excluded name through the bundler's tsconfig.
        scan: { 'src/main.ts': { files: { 'libs/ui/legacy/index.ts': '@org/ui/legacy' } } },
        extra,
      });
    const mappings = (h: ConfigHelpers) =>
      h
        .fromTsConfig('tsconfig.json')
        .package('@org/data', { version: '3.0.0' })
        .patch(['@org/ui/*'], {
          secondaries: {
            exclude: ['@org/ui/legacy', '@org/ui/legacy/*'],
            include: ['@org/ui/icons'],
          },
        });

    intended('D50', 'one config publishes what each rule says', async () => {
      const outcome = await characterise(endToEnd(mappings));

      expect(published(outcome)).toEqual({
        shared: ['b'],
        mappings: ['@org/auth', '@org/data/core', '@org/ui/button', '@org/ui/icons'],
      });
      expect(Object.fromEntries(built(outcome).mappingPackageOf)).toEqual({
        '@org/auth': '@org/auth',
        '@org/data/core': '@org/data',
        '@org/ui/button': '@org/ui/button',
        '@org/ui/icons': '@org/ui/icons',
      });
      expect(projected(outcome).mappings['@org/data/core']?.version).toBe('3.0.0');
      expect(projected(outcome).warnings).toEqual([taken('@org/auth')]);
    });

    it('a match with no version names its * key', async () => {
      const outcome = await characterise(
        endToEnd(mappings, {
          'package.json': JSON.stringify({
            name: 'shell',
            dependencies: { '@org/auth': 'workspace:*', b: '^1.0.0' },
          }),
          'libs/auth/package.json': JSON.stringify({ name: '@org/auth', version: '2.0.0' }),
        })
      );

      expect(outcome).toMatchObject({ throws: expect.stringContaining(".patch(['@org/ui/*'], {") });
    });

    it('.skip of a name inside the * key throws', async () => {
      const outcome = await characterise(
        endToEnd(h => h.fromTsConfig('tsconfig.json').skip(['@org/ui/legacy']))
      );

      expect(outcome).toMatchObject({
        throws: expect.stringContaining("exclude: ['@org/ui/legacy', '@org/ui/legacy/*']"),
      });
    });
  });

  // PR 3 review L4: a name the walk reaches by path goes through externals before it reaches its
  // package, so a group reached only through an external match publishes nothing.
  it('a reached match an external covers does not reach its prune: false group', async () => {
    const outcome = await characterise(
      overlapping(
        { '@org/ui/*': 'libs/ui/*/index.ts' },
        {
          sharedMappings: h =>
            h
              .fromTsConfig('tsconfig.json')
              .package('@org/ui', { secondaries: { glob: true, prune: false } }),
          libs: [],
          files: ['libs/ui/button/index.ts', 'libs/ui/legacy/index.ts'],
          externals: ['@org/ui/legacy'],
          scan: { 'src/main.ts': { files: { 'libs/ui/legacy/index.ts': './legacy' } } },
        }
      )
    );

    expect(published(outcome).mappings).toEqual([]);
  });
});

// What the fromPackageJson() calls select, one id per rule a2 changes.
describe('characterisation: selection calls', () => {
  const three = (
    shared: (h: ConfigHelpers) => FederationConfig['shared'],
    extra: Partial<FederationConfig> = {}
  ) =>
    characterise({
      files: {
        ...app({ a: '^1.0.0', b: '^1.0.0', c: '^1.0.0' }),
        ...installed('a', '1.0.0'),
        ...installed('b', '1.0.0'),
        ...installed('c', '1.0.0'),
      },
      config: exposing(shared, extra),
      scan: mainImports('a', 'b', 'c'),
    });
  const sharedKeys = async (outcome: Promise<Outcome>) =>
    Object.keys(projected(await outcome).shared).sort();

  intended('D44', 'two .only calls narrow, here to nothing, with a warning', async () => {
    const outcome = projected(
      await three(h => h.fromPackageJson('package.json', AUTO).only(['a']).only(['b']))
    );

    expect(outcome.shared).toEqual({});
    expect(outcome.warnings).toEqual([expect.stringContaining('shared selects no package')]);
  });

  intended('D5', 'a .skip after an .override removes it', async () => {
    const keys = await sharedKeys(
      three(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .override({ a: { ...AUTO } })
          .skip(['a'])
      )
    );

    expect(keys).toEqual(['b', 'c']);
  });

  intended('D5', 'an .only after an .override narrows it away', async () => {
    const keys = await sharedKeys(
      three(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .override({ a: { ...AUTO } })
          .only(['b'])
      )
    );

    expect(keys).toEqual(['b']);
  });

  it('a .skip, then an .override of the same name, shares it', async () => {
    const keys = await sharedKeys(
      three(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .skip(['a'])
          .override({ a: { ...AUTO } })
      )
    );

    expect(keys).toEqual(['a', 'b', 'c']);
  });

  intended('D6', 'a .patch after an .override of the same name merges into it', async () => {
    const outcome = projected(
      await three(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .override({ a: { ...AUTO, singleton: false } })
          .patch(['a'], { strictVersion: false })
      )
    );

    expect(outcome.shared['a']).toMatchObject({ singleton: false, strictVersion: false });
    expect(outcome.warnings).toEqual([]);
  });

  intended('D6', 'a second .patch of secondaries merges into the first', async () => {
    const outcome = projected(
      await characterise({
        files: {
          ...app({ p: '^1.0.0' }),
          ...installed(
            'p',
            '1.0.0',
            { exports: { '.': './index.js', './a': './a.js', './b': './b.js' } },
            { 'a.js': 'export {};', 'b.js': 'export {};' }
          ),
        },
        config: exposing(h =>
          h
            .fromPackageJson('package.json', AUTO)
            .patch(['p'], { secondaries: { exclude: ['a'] } })
            .patch(['p'], { secondaries: { exclude: ['b'] } })
        ),
        scan: mainImports('p', 'p/a', 'p/b'),
      })
    );

    // 4.x: the second skip list replaced the first, so 'p/a' was published again.
    expect(Object.keys(outcome.shared).sort()).toEqual(['p']);
  });

  it('an .override after a .patch of the same name replaces the patched value', async () => {
    const outcome = projected(
      await three(h =>
        h
          .fromPackageJson('package.json', AUTO)
          .patch(['a'], { singleton: false })
          .override({ a: { ...AUTO, strictVersion: false } })
      )
    );

    expect(outcome.shared['a']).toMatchObject({ singleton: true, strictVersion: false });
  });

  intended('D45', 'a .patch name that matches no dependency throws', async () => {
    const outcome = await three(h =>
      h.fromPackageJson('package.json', AUTO).patch(['ghost'], { singleton: false })
    );

    expect(outcome).toMatchObject({
      throws:
        ".patch() names 'ghost', which the dependencies of <ws>/package.json do not declare. " +
        'Add it to those dependencies, or fix the name.',
    });
  });

  intended('D45', 'an .only name that matches no dependency throws', async () => {
    const outcome = await three(h => h.fromPackageJson('package.json', AUTO).only(['a', 'ghost']));

    expect(outcome).toMatchObject({ throws: expect.stringContaining(".only() names 'ghost'") });
  });

  it('a .skip name that matches no dependency is silent', async () => {
    const outcome = projected(
      await three(h => h.fromPackageJson('package.json', AUTO).skip(['ghost']))
    );

    expect(Object.keys(outcome.shared).sort()).toEqual(['a', 'b', 'c']);
    expect(outcome.warnings).toEqual([]);
  });

  describe('a * in a call name', () => {
    const scoped = (shared: (h: ConfigHelpers) => FederationConfig['shared']) =>
      characterise({
        files: {
          ...app({ '@scope/a': '^1.0.0', b: '^1.0.0' }),
          ...installed('@scope/a', '1.0.0'),
          ...installed('b', '1.0.0'),
        },
        config: exposing(shared),
        scan: mainImports('@scope/a', 'b'),
      });

    intended('D58', ".skip(['@scope/*']) removes nothing, silently", async () => {
      const outcome = projected(
        await scoped(h => h.fromPackageJson('package.json', AUTO).skip(['@scope/*']))
      );

      expect(Object.keys(outcome.shared).sort()).toEqual(['@scope/a', 'b']);
      expect(outcome.warnings).toEqual([]);
    });

    intended('D58', ".only(['@scope/*']) throws as a typo", async () => {
      const outcome = await scoped(h => h.fromPackageJson('package.json', AUTO).only(['@scope/*']));

      expect(outcome).toMatchObject({
        throws: expect.stringContaining(".only() names '@scope/*', which the dependencies of"),
      });
    });

    it(".skip(['@scope']) removes the scope's packages", async () => {
      const keys = await sharedKeys(
        scoped(h => h.fromPackageJson('package.json', AUTO).skip(['@scope']))
      );

      expect(keys).toEqual(['b']);
    });
  });

  intended('D13', 'a RegExp or function in .skip throws', async () => {
    const outcome = await three(h =>
      h
        .fromPackageJson('package.json', AUTO)
        .skip([/^a$/, (name: string) => name === 'b'] as unknown as string[])
    );

    expect(outcome).toMatchObject({
      throws: expect.stringContaining('A RegExp or function in .skip() was removed in v5.'),
    });
  });

  // A RegExp entry threw under D13 before; the field itself throws now, whatever it holds.
  it.each([[[/^a$/]], [['a']], [[]]])('D46: a top-level skip %o throws', async skip => {
    expect(INTENDED_DIFFS.D46).toBeDefined();
    const outcome = await three(h => h.fromPackageJson('package.json', AUTO), {
      skip,
    } as Partial<FederationConfig>);

    expect(outcome).toMatchObject({
      throws: expect.stringContaining(
        "Top-level skip was removed in v5. Use each builder's .skip([...])."
      ),
    });
  });

  // A hand-written key is looked up from the workspace root, declared or not (4.x shared it as
  // written).
  it('a hand-written key outside dependencies is shared', async () => {
    const projection = projected(
      await characterise({
        files: { ...app({}), ...installed('ghost', '1.0.0') },
        config: exposing(() => ({ packages: { ghost: { ...AUTO, requiredVersion: '^1.0.0' } } })),
        scan: mainImports('ghost'),
      })
    );

    expect(projection.shared['ghost']).toMatchObject({ requiredVersion: '^1.0.0' });
  });
});

// A custom entry is a file with no package around it (sharing/04 a2).
describe('characterisation: custom entries', () => {
  // The canned scan answers for vendor/my-lib/index.js too: it imports `a`.
  const scanning = (...packages: string[]) => ({
    'src/main.ts': {
      'src/main.ts': { packages },
      'vendor/my-lib/index.js': { packages: ['a'] },
    },
  });
  const vendored = (prune?: boolean): Row => ({
    files: {
      ...app({ a: '^1.0.0', b: '^1.0.0' }),
      ...installed('a', '1.0.0'),
      ...installed('b', '1.0.0'),
      'vendor/my-lib/index.js': "import 'a';",
    },
    config: exposing(h =>
      h.fromPackageJson('package.json', AUTO).custom({
        'my-lib': {
          entryPoint: 'vendor/my-lib/index.js',
          version: '1.4.2',
          esm: true,
          ...(prune !== undefined && { prune }),
        },
      })
    ),
    scan: scanning('b'),
  });

  it('a reached custom entry is walked from its file', async () => {
    const row = vendored();
    const projection = projected(await characterise({ ...row, scan: scanning('my-lib') }));

    expect(Object.keys(projection.shared).sort()).toEqual(['a', 'my-lib']);
    expect(projection.shared['my-lib']).toMatchObject({
      entry: 'vendor/my-lib/index.js',
      version: '1.4.2',
      requiredVersion: '~1.4.0',
    });
  });

  it('an unreached custom entry is pruned', async () => {
    const projection = projected(await characterise(vendored()));

    expect(Object.keys(projection.shared)).toEqual(['b']);
  });

  it('an unreached custom entry with prune: false is published, with what it imports', async () => {
    const projection = projected(await characterise(vendored(false)));

    expect(Object.keys(projection.shared).sort()).toEqual(['a', 'b', 'my-lib']);
  });

  // The custom entry with extra fields, beside the declared packages.
  const customRow = (
    custom: Record<string, unknown>,
    scan: string[],
    pooled: string[] = []
  ): Row => ({
    ...vendored(),
    config: exposing(h =>
      h
        .fromPackageJson('package.json', AUTO)
        .patch(pooled, { build: 'pool', pool: 'vendor' })
        .custom({
          'my-lib': {
            entryPoint: 'vendor/my-lib/index.js',
            version: '1.4.2',
            esm: true,
            ...custom,
          },
        })
    ),
    scan: scanning(...scan),
  });

  snapshotRow('CU1', 'a reached custom entry', () => customRow({}, ['my-lib']));

  // One bundle for both; the package comes first, as normalize lists custom entries last.
  it('CU2: a custom entry pooled with a package', async () => {
    const outcome = built(
      await characterise(customRow({ build: 'pool', pool: 'vendor' }, ['my-lib', 'b'], ['b']))
    );

    expect(outcome.projection).toMatchSnapshot();
    expect(
      outcome.records.map(record => [record.packageName, Object.keys(record.entries)])
    ).toEqual([
      ['a', ['a']],
      ['b', ['b']],
      ['my-lib', ['my-lib']],
    ]);
  });

  it('CU3: an unreached custom entry with prune: false', async () => {
    const outcome = built(await characterise(customRow({ prune: false }, ['b'])));

    expect(outcome.projection).toMatchSnapshot();
    expect(outcome.unpublished).toEqual({});
  });

  // A custom entry is one file: a subpath under its key is no entry point of it, so it is neither
  // published nor left bare, and the bundler inlines it.
  it('CU4: a subpath under a custom key is inlined', async () => {
    const outcome = built(await characterise(customRow({}, ['my-lib', 'my-lib/sub'])));

    expect(outcome.projection).toMatchSnapshot();
    expect(outcome.projection.shared['my-lib/sub']).toBeUndefined();
    expect(outcome.bareImports).not.toContain('my-lib/sub');
    for (const bundle of Object.values(outcome.projection.bundles)) {
      expect(bundle.externals ?? []).not.toContain('my-lib/sub');
    }
  });

  // D73: the row set platform: 'node' too, which now throws; the snapshot moved with it.
  snapshotRow('CU5', 'a custom entry with chunks: false, preload: true', () =>
    customRow({ chunks: false, preload: true }, ['my-lib'])
  );
});

// Code splitting is set per package; the exposed bundle always splits (follow-ups/09).
describe('characterisation: chunks', () => {
  const files = { ...app({ a: '^1.0.0' }), ...installed('a', '1.0.0') };

  intended('D75', 'a top-level chunks throws, naming the per-package form', async () => {
    const outcome = await characterise({
      files,
      config: exposing(h => h.fromPackageJson('package.json', AUTO), {
        chunks: false,
      } as Partial<FederationConfig>),
      scan: mainImports('a'),
    });

    expect(outcome).toEqual({
      throws:
        "Top-level chunks was removed in v5. Use chunks per package, fromPackageJson('package.json', " +
        "{ chunks }) or fromTsConfig('tsconfig.json', { chunks }); the exposed modules always split. " +
        'See https://native-federation.com/docs/v5/migration#chunks.',
      warnings: [],
    });
  });

  intended('D75', 'a package that sets no chunks splits; one that sets it decides', async () => {
    const projection = projected(
      await characterise({
        files: { ...files, ...app({ a: '^1.0.0', b: '^1.0.0' }), ...installed('b', '1.0.0') },
        config: exposing(h =>
          h.fromPackageJson('package.json', AUTO).patch(['b'], { chunks: false })
        ),
        scan: mainImports('a', 'b'),
      })
    );

    expect(projection.bundles[sharedBundleOf('a', { build: 'package' }, 'browser')]!.chunks).toBe(
      true
    );
    expect(projection.bundles[sharedBundleOf('b', { build: 'package' }, 'browser')]!.chunks).toBe(
      false
    );
  });
});

// One platform per build: the top-level one (follow-ups/09).
describe('characterisation: platform', () => {
  const NODE = { platform: 'node' } as unknown as DependencyConfig;
  const REMOVED =
    'platform on a shared package was removed in v5. Use the top-level platform, ' +
    'withNativeFederation({ platform }). See https://native-federation.com/docs/v5/migration#platform.';
  const files = { ...app({ a: '^1.0.0', b: '^1.0.0' }), ...installed('a', '1.0.0') };
  const throwing = (shared: (h: ConfigHelpers) => FederationConfig['shared']) =>
    characterise({ files, config: exposing(shared), scan: mainImports('a') });

  intended('D73', 'a base cfg platform throws', async () => {
    expect(await throwing(h => h.fromPackageJson('package.json', { ...AUTO, ...NODE }))).toEqual({
      throws: REMOVED,
      warnings: [],
    });
  });

  intended('D73', 'a .patch platform throws', async () => {
    expect(await throwing(h => h.fromPackageJson('package.json', AUTO).patch(['a'], NODE))).toEqual(
      { throws: REMOVED, warnings: [] }
    );
  });

  intended('D73', 'an .override platform throws', async () => {
    expect(
      await throwing(h =>
        h.fromPackageJson('package.json', AUTO).override({ a: { ...AUTO, ...NODE } })
      )
    ).toEqual({ throws: REMOVED, warnings: [] });
  });

  intended('D73', 'a hand-written key with platform throws', async () => {
    expect(await throwing(() => ({ packages: { a: { ...AUTO, ...NODE } } }))).toEqual({
      throws: REMOVED,
      warnings: [],
    });
  });

  intended('D73', 'a custom entry with platform throws', async () => {
    const custom = { entryPoint: 'vendor/x.js', version: '1.0.0', ...NODE };
    expect(
      await throwing(h => h.fromPackageJson('package.json', AUTO).custom({ x: custom }))
    ).toEqual({ throws: REMOVED, warnings: [] });
  });

  intended('D73', 'a node config builds every shared bundle for node', async () => {
    const projection = projected(
      await characterise({
        files: { ...files, ...installed('b', '1.0.0') },
        config: exposing(
          h => h.fromPackageJson('package.json', AUTO).patch(['b'], { build: 'pool', pool: 'p' }),
          { platform: 'node' }
        ),
        scan: mainImports('a', 'b'),
      })
    );

    expect(Object.values(projection.bundles).map(bundle => bundle.platform)).toEqual([
      'node',
      'node',
    ]);
  });
});

// A package placed with packageJson lives outside node_modules (sharing/04 a2).
describe('characterisation: placed packages', () => {
  const placed = (lib: Record<string, unknown>, ...imports: string[]): Row => ({
    files: {
      ...app({ a: '^1.0.0' }),
      ...installed('a', '1.0.0'),
      ...installed(
        'lib',
        '2.3.4',
        { exports: { '.': './index.js', './sub': './sub.js' } },
        { 'sub.js': "import 'a';" },
        'vendor/lib'
      ),
    },
    config: exposing(h =>
      h.fromPackageJson('package.json', AUTO).override({
        lib: { ...AUTO, packageJson: 'vendor/lib/package.json', ...lib },
      })
    ),
    // The canned scan answers for vendor/lib/sub.js too: it imports `a`.
    scan: {
      'src/main.ts': {
        'src/main.ts': { packages: imports },
        'vendor/lib/sub.js': { packages: ['a'] },
      },
    },
  });

  it('a placed package is reached and shared from its folder', async () => {
    const projection = projected(
      await characterise(placed({ requiredVersion: { range: 'exact' } }, 'lib'))
    );

    expect(projection.shared['lib']).toMatchObject({
      entry: 'vendor/lib/index.js',
      version: '2.3.4',
      requiredVersion: '2.3.4',
    });
    expect(projection.warnings).toEqual([]);
  });

  // 4.x passed normalize with a version here, then dropped the record, which read none.
  intended('D63', 'a placed package without a version builds through the override', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app({ a: '^1.0.0' }),
          ...installed('a', '1.0.0'),
          ...installed('lib', '', { version: undefined }, {}, 'vendor/lib'),
        },
        config: exposing(h =>
          h.fromPackageJson('package.json', AUTO).override({
            lib: {
              ...AUTO,
              packageJson: 'vendor/lib/package.json',
              requiredVersion: { version: '1.0.0' },
            },
          })
        ),
        scan: mainImports('lib'),
      })
    );

    expect(projection.shared['lib']).toMatchObject({
      entry: 'vendor/lib/index.js',
      version: '1.0.0',
      requiredVersion: '~1.0.0',
    });
  });

  // 4.x shared only 'a' with includeSecondaries: false, which kept 'lib/sub' out.
  intended(
    'D21',
    'a reached secondary that is no key of its own opens at the placed package.json',
    async () => {
      const projection = projected(await characterise(placed({}, 'lib/sub')));

      expect(Object.keys(projection.shared).sort()).toEqual(['a', 'lib/sub']);
      expect(projection.shared['lib/sub']).toMatchObject({ entry: 'vendor/lib/sub.js' });
    }
  );
});

describe('characterisation: entry points scanned', () => {
  const files = {
    ...app({ a: '^1.0.0', b: '^1.0.0' }, { 'src/other.ts': '' }),
    ...installed('a', '1.0.0'),
    ...installed('b', '1.0.0'),
  };
  const scan = {
    'src/main.ts': { 'src/main.ts': { packages: ['a'] } },
    'src/other.ts': { 'src/other.ts': { packages: ['b'] } },
  };

  snapshotRow('C9', 'exposes only', () => ({
    files,
    config: exposing(h => h.fromPackageJson('package.json', AUTO)),
    scan,
  }));

  snapshotRow('C10', 'adapter entryPoints only', () => ({
    files,
    config: h => ({ name: 'shell', shared: h.fromPackageJson('package.json', AUTO) }),
    scan,
    options: { entryPoints: ['src/other.ts'] },
  }));

  intended('D4', 'adapter entryPoints are scanned next to exposes', async () => {
    const projection = projected(
      await characterise({
        files,
        config: exposing(h => h.fromPackageJson('package.json', AUTO)),
        scan,
        options: { entryPoints: ['src/other.ts'] },
      })
    );

    expect(Object.keys(projection.shared)).toEqual(['a', 'b']);
  });

  intended('D32', 'require() and the imports the compiler injects mark packages used', async () => {
    const projection = projected(
      await characterise({
        files: {
          ...app(
            { cjs: '^1.0.0', react: '^19.0.0', tslib: '^2.0.0', unused: '^1.0.0' },
            {
              'tsconfig.json': JSON.stringify({
                compilerOptions: { jsx: 'react-jsx', importHelpers: true },
              }),
              'src/main.tsx': "const c = require('cjs');\nexport const App = () => <p>{c}</p>;",
            }
          ),
          ...installed('cjs', '1.0.0'),
          ...installed(
            'react',
            '19.0.0',
            { exports: { '.': './index.js', './jsx-runtime': './jsx-runtime.js' } },
            // As the real one does, through ./cjs/react-jsx-runtime.*.js.
            { 'jsx-runtime.js': "require('react');" }
          ),
          ...installed('tslib', '2.0.0'),
          ...installed('unused', '1.0.0'),
        },
        config: exposing(h => h.fromPackageJson('package.json', AUTO), {
          exposes: { './Main': './src/main.tsx' },
        }),
        read: true,
      })
    );

    // Each was pruned before; `react` is kept through the runtime's own imports; `unused` is
    // still pruned.
    expect(Object.keys(projection.shared).sort()).toEqual([
      'cjs',
      'react',
      'react/jsx-runtime',
      'tslib',
    ]);
  });

  intended(
    'D39',
    '/// <reference> directives and the type imports behind them mark nothing',
    async () => {
      const projection = projected(
        await characterise({
          files: {
            ...app(
              { tx: '^1.0.0', py: '^1.0.0', unused: '^1.0.0' },
              {
                'src/main.ts':
                  '/// <reference types="tx" />\n/// <reference path="./types.d.ts" />\nexport const a = 1;',
                'src/types.d.ts': "import type { P } from 'py';\nexport declare const p: P;",
              }
            ),
            ...installed('tx', '1.0.0'),
            ...installed('py', '1.0.0'),
            ...installed('unused', '1.0.0'),
          },
          config: exposing(h => h.fromPackageJson('package.json', AUTO)),
          read: true,
        })
      );

      // As on 4.x, which read neither directive.
      expect(Object.keys(projection.shared)).toEqual([]);
    }
  );

  intended(
    'D32',
    'an entry resolves through the alias file, not its nearest tsconfig',
    async () => {
      const projection = projected(
        await characterise({
          files: {
            ...app(
              { pkg: '^1.0.0', unused: '^1.0.0' },
              {
                'tsconfig.json': JSON.stringify({
                  compilerOptions: { paths: { '@org/ui': ['libs/ui/index.ts'] } },
                }),
                'apps/x/tsconfig.json': JSON.stringify({ compilerOptions: {} }),
                'apps/x/src/main.ts': "import '@org/ui';",
                'libs/ui/index.ts': "import 'pkg';",
              }
            ),
            ...installed('pkg', '1.0.0'),
            ...installed('unused', '1.0.0'),
          },
          config: exposing(h => h.fromPackageJson('package.json', AUTO), {
            exposes: { './Main': './apps/x/src/main.ts' },
          }),
          read: true,
        })
      );

      // 4.x read apps/x/tsconfig.json, which maps nothing, so `@org/ui` stayed unresolved and
      // `pkg` was pruned.
      expect(Object.keys(projection.shared)).toEqual(['pkg']);
    }
  );

  // The rows below publish what 4.x published: sheriff answered each the same over these files.
  const readsTo = async (files: Files, options?: Row['options']) =>
    Object.keys(
      projected(
        await characterise({
          files: { ...files, ...installed('unused', '1.0.0') },
          config: exposing(h => h.fromPackageJson('package.json', AUTO)),
          read: true,
          options,
        })
      ).shared
    );

  it('keeps an installed package an alias pattern matches but no alias target holds', async () => {
    const shared = await readsTo({
      ...app(
        { '@org/ds': '^1.0.0', unused: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@org/*': ['libs/*'] } } }),
          'src/main.ts': "import '@org/ds';\nimport '@org/ui';",
          'libs/ui/index.ts': '',
        }
      ),
      ...installed('@org/ds', '1.0.0'),
    });
    expect(shared).toEqual(['@org/ds']);
  });

  it('keeps an installed package under a catch-all alias', async () => {
    const shared = await readsTo({
      ...app(
        { rxjs: '^7.0.0', unused: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '*': ['src/*'] } } }),
          'src/main.ts': "import 'rxjs';",
        }
      ),
      ...installed('rxjs', '7.0.0'),
    });
    expect(shared).toEqual(['rxjs']);
  });

  it('follows a bare import the baseUrl resolves', async () => {
    const shared = await readsTo({
      ...app(
        { pkg: '^1.0.0', unused: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.' } }),
          'src/main.ts': "import 'src/app/x';",
          'src/app/x.ts': "import 'pkg';",
        }
      ),
      ...installed('pkg', '1.0.0'),
    });
    expect(shared).toEqual(['pkg']);
  });

  // `${configDir}` expands to an absolute target (TypeScript 5.5+). Joined to the paths base
  // instead of resolved, it lost the edge, so `pkg` was pruned and inlined without a warning.
  it.skipIf(/^5\.[0-4]$/.test(ts.versionMajorMinor))(
    'follows a bare import through an alias with an absolute target',
    async () => {
      const shared = await readsTo({
        ...app(
          { pkg: '^1.0.0', unused: '^1.0.0' },
          {
            'tsconfig.json': JSON.stringify({
              compilerOptions: { paths: { '@app/*': ['${configDir}/src/app/*'] } },
            }),
            'src/main.ts': "import '@app/x';",
            'src/app/x.ts': "import 'pkg';",
          }
        ),
        ...installed('pkg', '1.0.0'),
      });
      expect(shared).toEqual(['pkg']);
    }
  );

  // The row above passes a tsConfig; an adapter that passes none resolves through the alias file.
  it('follows a bare import the baseUrl of the alias file resolves, without a tsConfig', async () => {
    const shared = await readsTo(
      {
        ...app(
          { pkg: '^1.0.0', unused: '^1.0.0' },
          {
            'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: 'src' } }),
            'src/main.ts': "import 'app/feature';",
            'src/app/feature.ts': "import 'pkg';",
          }
        ),
        ...installed('pkg', '1.0.0'),
      },
      { tsConfig: undefined }
    );
    expect(shared).toEqual(['pkg']);
  });

  // Red on 6f0bd5c with or without a tsConfig: the package's `utils` resolved to src/utils.
  it("keeps what an installed package imports by a name the app's baseUrl also holds", async () => {
    const shared = await readsTo({
      ...app(
        { pkg: '^1.0.0', utils: '^1.0.0', 'app-only-dep': '^1.0.0', unused: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: 'src' } }),
          'src/main.ts': "import 'pkg';",
          'src/utils/index.ts': "import 'app-only-dep';",
        }
      ),
      ...installed('pkg', '1.0.0', {}, { 'index.js': "import 'utils';" }),
      ...installed('utils', '1.0.0'),
      ...installed('app-only-dep', '1.0.0'),
    });
    expect(shared).toEqual(['pkg', 'utils']);
  });

  it('follows a package.json imports specifier', async () => {
    const shared = await readsTo({
      ...app(
        { pkg: '^1.0.0', unused: '^1.0.0' },
        {
          'package.json': JSON.stringify({
            name: 'shell',
            version: '1.0.0',
            dependencies: { pkg: '^1.0.0', unused: '^1.0.0' },
            imports: { '#lib': './src/lib/x.ts' },
          }),
          'tsconfig.json': JSON.stringify({
            compilerOptions: { module: 'esnext', moduleResolution: 'bundler' },
          }),
          'src/main.ts': "import '#lib';",
          'src/lib/x.ts': "import 'pkg';",
        }
      ),
      ...installed('pkg', '1.0.0'),
    });
    expect(shared).toEqual(['pkg']);
  });

  intended('D39', 'a package reached only by import type is pruned', async () => {
    const shared = await readsTo({
      ...app(
        { typed: '^1.0.0', unused: '^1.0.0' },
        { 'src/main.ts': "import type { T } from 'typed';\nexport type A = T;" }
      ),
      ...installed('typed', '1.0.0'),
    });
    expect(shared).toEqual([]);
  });

  // The row above stops at the first hop; this one fails if type edges are followed again.
  intended('D39', 'a package behind a type-imported file is pruned', async () => {
    const shared = await readsTo({
      ...app(
        { side: '^1.0.0', unused: '^1.0.0' },
        {
          'src/main.ts': "import type { T } from './types';\nexport type A = T;",
          'src/types.ts': "import 'side';\nexport type T = 1;",
        }
      ),
      ...installed('side', '1.0.0'),
    });
    expect(shared).toEqual([]);
  });

  intended('D39', 'a mapping reached only by import type is pruned', async () => {
    const { mappings } = projected(
      await characterise({
        files: app(
          {},
          {
            'tsconfig.json': JSON.stringify({
              compilerOptions: {
                paths: { '@org/ui': ['libs/ui/index.ts'], '@org/kit': ['libs/kit/index.ts'] },
              },
            }),
            'src/main.ts': "import '@org/ui';\nimport type { Kit } from '@org/kit';",
            'libs/ui/index.ts': 'export {};',
            'libs/kit/index.ts': 'export type Kit = string;',
          }
        ),
        config: exposing(
          () => undefined,
          h => ({ sharedMappings: h.fromTsConfig('tsconfig.json') })
        ),
        read: true,
      })
    );
    expect(Object.keys(mappings)).toEqual(['@org/ui']);
  });

  // The ng-packagr layout: `index.d.ts` has no script beside it, so the walk follows the script its
  // package.json exports. 4.x read the declaration file only, which kept `typed` and pruned
  // `runtime-only`; without this, D39 would prune both.
  intended('D39', 'a paths alias into a built library follows the script it exports', async () => {
    const shared = await readsTo({
      ...app(
        { typed: '^1.0.0', 'runtime-only': '^1.0.0', unused: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({
            compilerOptions: { paths: { '@org/lib': ['dist/lib'] } },
          }),
          'src/main.ts': "import { x } from '@org/lib';\nexport const y = x;",
          'dist/lib/package.json': JSON.stringify({
            name: '@org/lib',
            version: '1.0.0',
            typings: './index.d.ts',
            module: './fesm2022/org-lib.mjs',
            exports: {
              './package.json': { default: './package.json' },
              '.': { types: './index.d.ts', default: './fesm2022/org-lib.mjs' },
            },
          }),
          'dist/lib/index.d.ts': "import type { T } from 'typed';\nexport declare const x: T;",
          'dist/lib/fesm2022/org-lib.mjs':
            "import 'runtime-only';\nimport { t } from 'typed';\nexport const x = t;",
        }
      ),
      ...installed('typed', '1.0.0'),
      ...installed('runtime-only', '1.0.0'),
    });
    expect(shared.sort()).toEqual(['runtime-only', 'typed']);
  });

  // Each of these imports runs, so none may be pruned as a type edge (D39).
  it('keeps a package imported with a type and a value binding', async () => {
    const shared = await readsTo({
      ...app(
        { mixed: '^1.0.0', unused: '^1.0.0' },
        { 'src/main.ts': "import { type C, D } from 'mixed';\nexport const d: C = D;" }
      ),
      ...installed('mixed', '1.0.0'),
    });
    expect(shared).toEqual(['mixed']);
  });

  it('keeps a package imported with type bindings only under verbatimModuleSyntax', async () => {
    const shared = await readsTo({
      ...app(
        { verbatim: '^1.0.0', unused: '^1.0.0' },
        {
          'tsconfig.json': JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
          'src/main.ts': "import { type B } from 'verbatim';\nexport type A = B;",
        }
      ),
      ...installed('verbatim', '1.0.0'),
    });
    expect(shared).toEqual(['verbatim']);
  });

  it('keeps a package one file imports as a type and another as a value', async () => {
    const shared = await readsTo({
      ...app(
        { both: '^1.0.0', unused: '^1.0.0' },
        {
          'src/main.ts': "import type { T } from 'both';\nimport './other';\nexport type A = T;",
          'src/other.ts': "import 'both';",
        }
      ),
      ...installed('both', '1.0.0'),
    });
    expect(shared).toEqual(['both']);
  });

  it('publishes the same for two exposes in either order', async () => {
    const twoExposes = async (exposes: Record<string, string>) =>
      projected(
        await characterise({
          files: {
            ...app(
              { a: '^1.0.0', b: '^1.0.0', unused: '^1.0.0' },
              { 'src/a.ts': "import 'a';", 'src/b.ts': "import 'b';\nimport './a';" }
            ),
            ...installed('a', '1.0.0'),
            ...installed('b', '1.0.0'),
            ...installed('unused', '1.0.0'),
          },
          config: exposing(h => h.fromPackageJson('package.json', AUTO), { exposes }),
          read: true,
        })
      );

    const forward = await twoExposes({ './A': './src/a.ts', './B': './src/b.ts' });
    const reversed = await twoExposes({ './B': './src/b.ts', './A': './src/a.ts' });

    expect(Object.keys(forward.shared)).toEqual(['a', 'b']);
    expect(reversed).toEqual(forward);
  });
});

// `externals` name what something else provides at runtime. The host SDK is installed for the
// build but is not a dependency of the app, so shareAll does not share it.
describe('characterisation: externals', () => {
  const sharedWith = async (externals: string[], files: Files, dependencies = ['only-sdk']) =>
    Object.keys(
      projected(
        await characterise({
          files: {
            ...app(Object.fromEntries([...dependencies, 'unused'].map(d => [d, '^1.0.0'])), files),
            ...installed('only-sdk', '1.0.0'),
            ...installed('unused', '1.0.0'),
          },
          config: exposing(h => h.fromPackageJson('package.json', AUTO), {
            externals,
          }),
          read: true,
        })
      ).shared
    ).sort();

  // The control for the D41 rows: without the external, the walk reaches `only-sdk`.
  it('a package only an installed non-dependency imports is shared', async () => {
    const shared = await sharedWith([], {
      'src/main.ts': "import 'host-sdk';",
      ...installed('host-sdk', '1.0.0', {}, { 'index.js': "import 'only-sdk';" }),
    });
    expect(shared).toEqual(['only-sdk']);
  });

  intended('D41', 'a package only an external imports is not shared', async () => {
    const shared = await sharedWith(['host-sdk'], {
      'src/main.ts': "import 'host-sdk';",
      ...installed('host-sdk', '1.0.0', {}, { 'index.js': "import 'only-sdk';" }),
    });
    expect(shared).toEqual([]);
  });

  intended('D41', 'a wildcard external stops the walk', async () => {
    const shared = await sharedWith(['@host/*'], {
      'src/main.ts': "import '@host/sdk';",
      ...installed('@host/sdk', '1.0.0', {}, { 'index.js': "import 'only-sdk';" }),
    });
    expect(shared).toEqual([]);
  });

  // `@org/shell-sdk` is a `paths` alias into the workspace, not an installed package; only its
  // source imports `only-sdk` and the mapping `@org/auth`.
  const aliasedSdk = async (externals: string[]) => {
    const { shared, mappings } = projected(
      await characterise({
        files: {
          ...app(
            { 'only-sdk': '^1.0.0', unused: '^1.0.0' },
            {
              'tsconfig.json': JSON.stringify({
                compilerOptions: {
                  paths: {
                    '@org/shell-sdk': ['libs/shell-sdk/src/index.ts'],
                    '@org/auth': ['libs/auth/src/index.ts'],
                  },
                },
              }),
              'src/main.ts': "import '@org/shell-sdk';",
            }
          ),
          'libs/shell-sdk/src/index.ts': "import 'only-sdk';\nimport '@org/auth';",
          'libs/auth/package.json': JSON.stringify({ name: '@org/auth', version: '1.0.0' }),
          'libs/auth/src/index.ts': 'export {};',
          ...installed('only-sdk', '1.0.0'),
          ...installed('unused', '1.0.0'),
        },
        config: exposing(
          h => h.fromPackageJson('package.json', AUTO),
          h => ({
            sharedMappings: h.fromTsConfig('tsconfig.json').only(['@org/auth']),
            externals,
          })
        ),
        read: true,
      })
    );
    return { shared: Object.keys(shared).sort(), mappings: Object.keys(mappings) };
  };

  // The control for the next row: without the external, the walk enters the aliased lib.
  it('what only an aliased workspace lib imports is shared', async () => {
    expect(await aliasedSdk([])).toEqual({ shared: ['only-sdk'], mappings: ['@org/auth'] });
  });

  intended('D41', 'an external a paths alias maps into the workspace stops the walk', async () => {
    expect(await aliasedSdk(['@org/shell-sdk'])).toEqual({ shared: [], mappings: [] });
  });

  // Externals win: the declaration is dropped before the walk, so `both` is neither built nor
  // published, and the walk does not reach `only-sdk` through it.
  intended('D41', 'a shared package also external is not published, with a warning', async () => {
    const { shared, warnings } = projected(
      await characterise({
        files: {
          ...app({ both: '^1.0.0', 'only-sdk': '^1.0.0' }, { 'src/main.ts': "import 'both';" }),
          ...installed('both', '1.0.0', {}, { 'index.js': "import 'only-sdk';" }),
          ...installed('only-sdk', '1.0.0'),
        },
        config: exposing(h => h.fromPackageJson('package.json', AUTO), {
          externals: ['both'],
        }),
        read: true,
      })
    );
    expect(Object.keys(shared)).toEqual([]);
    expect(warnings).toContain(
      "'both' is declared in shared but matches the external 'both'; externals win, so it is not built or published. To silence this, leave 'both' out of shared, e.g. with fromPackageJson(...).skip(['both'])."
    );
  });

  intended('D41', 'a mapping a wildcard external also matches is not published', async () => {
    const { shared, mappings, warnings } = projected(
      await characterise({
        files: {
          ...app(
            { 'only-sdk': '^1.0.0' },
            {
              'tsconfig.json': JSON.stringify({
                compilerOptions: { paths: { '@org/auth': ['libs/auth/src/index.ts'] } },
              }),
              'src/main.ts': "import '@org/auth';",
            }
          ),
          'libs/auth/package.json': JSON.stringify({ name: '@org/auth', version: '1.0.0' }),
          'libs/auth/src/index.ts': "import 'only-sdk';",
          ...installed('only-sdk', '1.0.0'),
        },
        config: exposing(
          h => h.fromPackageJson('package.json', AUTO),
          h => ({
            sharedMappings: h.fromTsConfig('tsconfig.json').only(['@org/auth']),
            externals: ['@org/*'],
          })
        ),
        read: true,
      })
    );
    expect({ shared: Object.keys(shared), mappings: Object.keys(mappings) }).toEqual({
      shared: [],
      mappings: [],
    });
    expect(warnings).toContain(
      "'@org/auth' is declared in sharedMappings but matches the external '@org/*'; externals win, so it is not built or published. To silence this, leave it out of sharedMappings: skip its paths key, or exclude it in its package's secondaries."
    );
  });
});

// How an `exports` entry resolves today. Hand-written keys, so the resolver runs for each one.
describe('characterisation: exports resolution', () => {
  const resolving = (key: string, exports: unknown, files: Record<string, string>): Row => ({
    files: {
      ...app({ p: '^1.0.0' }),
      ...installed('p', '1.0.0', { exports, main: 'main.js' }, { 'main.js': '', ...files }),
    },
    config: exposing(h =>
      h.fromPackageJson('package.json', AUTO).only([inferPackageFromSecondary(key)])
    ),
    scan: mainImports(key),
  });

  snapshotRow('E1', 'a null target is not exported', () =>
    resolving('p', { '.': null, './x': './x.js' }, { 'x.js': '' })
  );

  namedPackageRow('E2', "an exact key wins over './*' listed before it", ['p', 'p/sub'], () =>
    resolving(
      'p/sub',
      { '.': './index.js', './*': './dist/*.js', './sub': './sub/index.js' },
      { 'dist/sub.js': '', 'sub/index.js': '' }
    )
  );

  namedPackageRow('E3', 'the pattern with the longer prefix wins', ['p', 'p/a/b/c'], () =>
    resolving(
      'p/a/b/c',
      { '.': './index.js', './a/*': './x/*.js', './a/b/*': './y/*.js' },
      { 'x/b/c.js': '', 'y/c.js': '' }
    )
  );

  namedPackageRow(
    'E4',
    'a pattern with a suffix after the star matches',
    ['p', 'p/feature.js'],
    () =>
      resolving(
        'p/feature.js',
        { '.': './index.js', './*.js': './dist/*.js' },
        { 'dist/feature.js': '' }
      )
  );

  namedPackageRow('E5', 'a target with two stars replaces both', ['p', 'p/a'], () =>
    resolving('p/a', { '.': './index.js', './*': './dist/*/*.js' }, { 'dist/a/a.js': '' })
  );

  snapshotRow('E6', 'an array skips a target that leaves the package', () =>
    resolving('p', { '.': ['../outside.js', './index.js'] }, {})
  );

  intended('D25', 'E7, a browser build skips the node condition', async () => {
    const { shared } = projected(
      await characterise(
        resolving(
          'p',
          { '.': { node: './node.js', browser: './browser.js' } },
          { 'node.js': '', 'browser.js': '' }
        )
      )
    );
    expect(shared['p']?.entry).toBe('node_modules/p/browser.js');
  });

  snapshotRow('E8', 'an array skips an element whose matching condition is null', () =>
    resolving('p', { '.': [{ import: null }, './index.js'] }, {})
  );

  snapshotRow('E9', 'default: null blocks the entry when no other condition matches', () =>
    resolving('p', { '.': { import: { node: './node.mjs' }, default: null } }, { 'node.mjs': '' })
  );

  const entryOf = async (
    manifest: Record<string, unknown>,
    files: Record<string, string>,
    platform: 'browser' | 'node' = 'browser'
  ) => {
    // A D73 rewrite: 4.x and next.2 set the platform on the package, now the config sets it.
    const { shared } = projected(
      await characterise({
        files: {
          ...app({ p: '^1.0.0' }),
          ...installed('p', '1.0.0', { main: 'main.js', ...manifest }, { 'main.js': '', ...files }),
        },
        config: exposing(
          h => h.fromPackageJson('package.json', AUTO).only(['p']).override({ p: AUTO }),
          { platform }
        ),
        scan: mainImports('p'),
      })
    );
    return shared['p']?.entry;
  };

  // Each row's 4.x entry is in its comment.
  intended('D25', 'default listed before import wins', async () => {
    // e.mjs on both
    const exports = { '.': { default: './d.js', import: './e.mjs' } };
    const files = { 'd.js': '', 'e.mjs': '' };
    expect(await entryOf({ exports }, files)).toBe('node_modules/p/d.js');
    expect(await entryOf({ exports }, files, 'node')).toBe('node_modules/p/d.js');
  });

  intended('D25', 'each platform takes its own condition before default', async () => {
    // d.js on both
    const exports = { '.': { node: './n.js', browser: './b.js', default: './d.js' } };
    const files = { 'n.js': '', 'b.js': '', 'd.js': '' };
    expect(await entryOf({ exports }, files)).toBe('node_modules/p/b.js');
    expect(await entryOf({ exports }, files, 'node')).toBe('node_modules/p/n.js');
  });

  intended('D25', 'a condition outside the platform set is never taken', async () => {
    // rn.js on both
    const exports = { '.': { 'react-native': './rn.js', browser: './b.js', node: './n.js' } };
    const files = { 'rn.js': '', 'b.js': '', 'n.js': '' };
    expect(await entryOf({ exports }, files)).toBe('node_modules/p/b.js');
    expect(await entryOf({ exports }, files, 'node')).toBe('node_modules/p/n.js');
  });

  intended('D25', 'require alone matches nothing, so main is read', async () => {
    // c.cjs
    const exports = { '.': { require: './c.cjs' } };
    expect(await entryOf({ exports }, { 'c.cjs': '' })).toBe('node_modules/p/main.js');
  });

  intended('D25', "rxjs 7.8.2's root takes es2015 on browser and node on node", async () => {
    // dist/esm/index.js on both
    const exports = {
      '.': {
        types: './dist/types/index.d.ts',
        node: './dist/cjs/index.js',
        require: './dist/cjs/index.js',
        es2015: './dist/esm/index.js',
        default: './dist/esm5/index.js',
      },
    };
    const files = { 'dist/cjs/index.js': '', 'dist/esm/index.js': '', 'dist/esm5/index.js': '' };
    expect(await entryOf({ exports }, files)).toBe('node_modules/p/dist/esm/index.js');
    expect(await entryOf({ exports }, files, 'node')).toBe('node_modules/p/dist/cjs/index.js');
  });

  intended('D25', 'es5 and esm are not es-year conditions', async () => {
    // e.mjs
    const exports = { '.': { es5: './5.js', esm: './e.mjs', default: './d.js' } };
    const files = { '5.js': '', 'e.mjs': '', 'd.js': '' };
    expect(await entryOf({ exports }, files)).toBe('node_modules/p/d.js');
    expect(await entryOf({ exports }, files, 'node')).toBe('node_modules/p/d.js');
  });

  intended('D25', 'a browser entry reads the browser field before module', async () => {
    // m.js
    const manifest = { exports: undefined, browser: 'b.js', module: 'm.js' };
    expect(await entryOf(manifest, { 'b.js': '', 'm.js': '' })).toBe('node_modules/p/b.js');
  });
});
