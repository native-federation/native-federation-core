// Core end to end on the ./typescript provider, for what only a compiler knows; every other core spec
// but real-bundler.spec.ts runs on stand-ins. The provider's own specs pin each fact by itself.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import ts from 'typescript';
import { typescriptProvider } from '../../typescript.js';
import { typescriptOptions } from '../typescript/__test-helpers__/typescript-providers.js';
import { contextFor } from '../config/__test-helpers__/config-helpers.js';
import { fromTsConfig } from '../config/from-ts-config.js';
import {
  app,
  AUTO,
  characterise,
  exposing,
  installed,
  intended,
} from './__test-helpers__/characterisation/fixtures.js';
import { projected, type Files, type Row } from './__test-helpers__/characterisation/harness.js';
import type { FederationInfo } from '../domain/core/federation-info.contract.js';
import { createWorkspace, FIXTURE } from './__test-helpers__/workspace-harness.js';

afterEach(() => vi.restoreAllMocks());

describe('what the walk publishes', () => {
  // The rows below publish what 4.x published over these files.
  const readsTo = async (files: Files, options?: Row['options']) =>
    Object.keys(
      projected(
        await characterise({
          files: { ...files, ...installed('unused', '1.0.0') },
          config: exposing(h => h.fromPackageJson('package.json', AUTO)),
          read: true,
          providers: typescriptOptions,
          options,
        })
      ).shared
    );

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
        providers: typescriptOptions,
      })
    );

    // 4.x pruned each; `react` is kept through the runtime's own imports.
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
          providers: typescriptOptions,
        })
      );

      // As on 4.x, which read neither directive.
      expect(Object.keys(projection.shared)).toEqual([]);
    }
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
  // instead of resolved, it would lose the edge, so `pkg` would be pruned and inlined silently.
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

  // The app's baseUrl must not resolve the package's `utils` to src/utils.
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
});

describe('what a save rebuilds', () => {
  // B's decision names b/index.ts and t.ts; it flips through x.ts and re.ts. A file no import
  // reaches is outside the analysis program, so it cannot flip anything.
  it.each([
    ['', {}],
    [', with a caching bundler', { cachesSources: true, cachesResolutions: true }],
  ])(
    "x.ts, which A's barrel reaches, imports re.ts, which augments the t.ts B deep-imports%s",
    async (_, bundler) => {
      const ws = await createWorkspace(bundler, {
        provider: typescriptProvider,
      });

      const { rebuilt } = await ws.save({
        files: { 'libs/a/x.ts': `import './re';\n${FIXTURE['libs/a/x.ts']}` },
      });

      expect(rebuilt.sort()).toEqual(['A', 'B']);
      await ws.expectMatchesFullBuild();
    }
  );
});

// A's compiled barrel no longer exports `s`, so B must hold star.ts itself.
it('inlines a file the barrel only reaches through `export type *`', async () => {
  const ws = await createWorkspace({}, { provider: typescriptProvider });
  const bundleOf = (name: string) => {
    const read = (file: string) => fs.readFileSync(path.join(ws.root, 'dist', file), 'utf-8');
    const { shared }: FederationInfo = JSON.parse(read('remoteEntry.json'));
    return read(shared.find(({ packageName }) => packageName === name)!.entries[name]!);
  };
  expect(bundleOf('@org/b')).not.toContain('star.ts');

  const typeStar = FIXTURE['libs/a/index.ts']!.replace(
    `export * from './star'`,
    `export type * from './star'`
  );
  await ws.save({ files: { 'libs/a/index.ts': typeStar } });

  expect(bundleOf('@org/b')).toContain('star.ts');
  await ws.expectMatchesFullBuild();
});

it('reads a real tsconfig through extends', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-from-ts-config-')));
  try {
    fs.writeFileSync(
      path.join(root, 'tsconfig.base.json'),
      JSON.stringify({ compilerOptions: { paths: { '@org/ui': ['libs/ui/index.ts'] } } })
    );
    fs.writeFileSync(
      path.join(root, 'tsconfig.json'),
      JSON.stringify({ extends: './tsconfig.base.json' })
    );

    const result = await fromTsConfig('tsconfig.json').get(contextFor(root, typescriptProvider));

    expect(result).toStrictEqual({
      packages: { '@org/ui': { entries: { '@org/ui': 'libs/ui/index.ts' } } },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
