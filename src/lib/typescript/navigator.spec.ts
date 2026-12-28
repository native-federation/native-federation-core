import { describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import ts from 'typescript';
import { createTypescriptNavigator } from './navigator.js';
import { typescriptNavigator } from '../../typescript.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { ImportEdge, ProviderOptions } from '../domain/core/providers.contract.js';

const ROOT = path.resolve('/ws');
const f = (p: string) => path.join(ROOT, p);
const TSCONFIG = f('tsconfig.json');
const NONE = { aliases: {} };

const context = (overrides: Partial<ProviderOptions> = {}): ProviderOptions => ({
  workspaceRoot: ROOT,
  aliasSource: null,
  tsConfig: null,
  ...overrides,
});

const withCompilerOptions = (io: MemoryIo, compilerOptions: object) =>
  io.setFile(TSCONFIG, JSON.stringify({ compilerOptions }));

function edgesOf(io: MemoryIo, file: string, ctx = context()): ImportEdge[] {
  return [...createTypescriptNavigator(io, ctx).imports(f(file), NONE)];
}

const kinds = (edges: readonly ImportEdge[]) => edges.map(e => `${e.kind} ${e.specifier}`);

describe('createTypescriptNavigator: imports', () => {
  it('lists static, re-export, dynamic and require() specifiers in source order', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `import { x } from 'pkg-a';
       export { y } from './b';
       const lazy = () => import('pkg-lazy');
       const cjs = require('pkg-cjs');`
    );
    expect(kinds(edgesOf(io, 'a.ts'))).toEqual([
      'value pkg-a',
      'value ./b',
      'value pkg-lazy',
      'value pkg-cjs',
    ]);
  });

  it('marks an import the compiled file drops as a type edge', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `import type { A } from 'only-type';
       import { type B } from 'named-types';
       import { type C, D } from 'mixed';
       export type { E } from 'export-type';
       type F = import('import-type').F;
       import G = require('equals');
       import type H = require('equals-type');`
    );
    expect(kinds(edgesOf(io, 'a.ts'))).toEqual([
      'type only-type',
      'type named-types',
      'value mixed',
      'type export-type',
      'type import-type',
      'value equals',
      'type equals-type',
    ]);
  });

  it('keeps a type-only named import as a value under verbatimModuleSyntax', () => {
    const io = withCompilerOptions(
      createMemoryIo().setFile(f('a.ts'), `import { type B } from 'named-types';`),
      { verbatimModuleSyntax: true }
    );
    expect(kinds(edgesOf(io, 'a.ts', context({ tsConfig: TSCONFIG })))).toEqual([
      'value named-types',
    ]);
  });

  // TS 5.0-5.4 emits `import 'x'` and `export {} from 'y'` for these under `preserve` and
  // `error`; 5.5 stopped honouring the option, so from there they are dropped as usual.
  const keepsTypeOnly = /^5\.[0-4]$/.test(ts.versionMajorMinor);
  it.each(['preserve', 'error'])(
    'treats type-only named imports and exports by the TypeScript version under importsNotUsedAsValues: %s',
    importsNotUsedAsValues => {
      const io = withCompilerOptions(
        createMemoryIo().setFile(
          f('a.ts'),
          `import { type A } from 'x'; export { type B } from 'y';`
        ),
        { importsNotUsedAsValues }
      );
      const kind = keepsTypeOnly ? 'value' : 'type';
      expect(kinds(edgesOf(io, 'a.ts', context({ tsConfig: TSCONFIG })))).toEqual([
        `${kind} x`,
        `${kind} y`,
      ]);
    }
  );

  it('gives one edge per kind for a specifier imported as a type and as a value', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `import type { A } from 'pkg'; import { b } from 'pkg';`
    );
    expect(kinds(edgesOf(io, 'a.ts'))).toEqual(['type pkg', 'value pkg']);
  });

  it('marks a stylesheet, JSON or other loaded file as an asset edge', () => {
    const io = createMemoryIo().setFile(
      f('a.ts'),
      `import './styles.css'; import data from 'pkg/config.json'; import raw from './x.svg?raw';
       import 'socket.io';`
    );
    expect(kinds(edgesOf(io, 'a.ts'))).toEqual([
      'asset ./styles.css',
      'asset pkg/config.json',
      'asset ./x.svg?raw',
      'value socket.io',
    ]);
  });

  it('lists `/// <reference>` directives as type edges', () => {
    const io = createMemoryIo()
      .setFile(f('a.ts'), `/// <reference path="globals.d.ts" />\nexport const a = 1;`)
      .setFile(f('globals.d.ts'), `declare const g: number;`);
    expect(edgesOf(io, 'a.ts')).toEqual([
      { specifier: './globals.d.ts', file: f('globals.d.ts'), kind: 'type' },
    ]);
  });

  it('reports react/jsx-runtime for a file with JSX under jsx: react-jsx', () => {
    const io = withCompilerOptions(
      createMemoryIo()
        .setFile(f('a.tsx'), `export const A = () => <div />;`)
        .setFile(f('b.tsx'), `export const b = 1;`),
      { jsx: 'react-jsx' }
    );
    const ctx = context({ tsConfig: TSCONFIG });
    expect(kinds(edgesOf(io, 'a.tsx', ctx))).toEqual(['value react/jsx-runtime']);
    expect(edgesOf(io, 'b.tsx', ctx)).toEqual([]);
  });

  it.each(['js', 'mjs', 'cjs', 'jsx'])('reports the JSX runtime for a .%s file too', ext => {
    const io = withCompilerOptions(
      createMemoryIo().setFile(f(`a.${ext}`), `export const A = () => <div />;`),
      { jsx: 'react-jsx' }
    );
    expect(kinds(edgesOf(io, `a.${ext}`, context({ tsConfig: TSCONFIG })))).toEqual([
      'value react/jsx-runtime',
    ]);
  });

  it('reports the runtime of jsxImportSource, react-jsxdev and a file pragma', () => {
    const io = withCompilerOptions(
      createMemoryIo()
        .setFile(f('a.tsx'), `export const A = () => <></>;`)
        .setFile(f('b.tsx'), `/** @jsxImportSource solid-js */\nexport const B = () => <p />;`),
      { jsx: 'react-jsxdev', jsxImportSource: 'preact' }
    );
    const ctx = context({ tsConfig: TSCONFIG });
    expect(kinds(edgesOf(io, 'a.tsx', ctx))).toEqual(['value preact/jsx-dev-runtime']);
    expect(kinds(edgesOf(io, 'b.tsx', ctx))).toEqual(['value solid-js/jsx-dev-runtime']);
  });

  it('reads the jsxImportSource pragma only from the comments that open the file', () => {
    const io = withCompilerOptions(
      createMemoryIo().setFile(
        f('a.tsx'),
        `export const A = () => <p />;\n/** @jsxImportSource solid-js */\nexport const b = 1;`
      ),
      { jsx: 'react-jsx' }
    );
    expect(kinds(edgesOf(io, 'a.tsx', context({ tsConfig: TSCONFIG })))).toEqual([
      'value react/jsx-runtime',
    ]);
  });

  it('reports no runtime without the automatic JSX transform', () => {
    const io = withCompilerOptions(
      createMemoryIo().setFile(f('a.tsx'), `export const A = () => <div />;`),
      { jsx: 'preserve' }
    );
    expect(edgesOf(io, 'a.tsx', context({ tsConfig: TSCONFIG }))).toEqual([]);
  });

  it('reports tslib for every TypeScript file under importHelpers', () => {
    const io = withCompilerOptions(
      createMemoryIo()
        .setFile(f('a.ts'), `export const a = 1;`)
        .setFile(f('b.js'), `export const b = 1;`)
        .setFile(f('c.d.ts'), `export declare const c: number;`),
      { importHelpers: true }
    );
    const ctx = context({ tsConfig: TSCONFIG });
    expect(kinds(edgesOf(io, 'a.ts', ctx))).toEqual(['value tslib']);
    expect(edgesOf(io, 'b.js', ctx)).toEqual([]);
    expect(edgesOf(io, 'c.d.ts', ctx)).toEqual([]);
  });

  it('reads emit options from tsConfig, never from the alias file', () => {
    const io = withCompilerOptions(createMemoryIo().setFile(f('a.ts'), `export const a = 1;`), {
      importHelpers: true,
    });
    expect(edgesOf(io, 'a.ts', context({ aliasSource: TSCONFIG }))).toEqual([]);
  });

  // A declaration file is dropped by the compile, so nothing it imports runs.
  it('marks every script edge of a declaration file as a type edge', () => {
    const io = createMemoryIo().setFile(
      f('a.d.ts'),
      `import { X } from 'pkg'; export * from './b'; import './theme.css';`
    );
    expect(kinds(edgesOf(io, 'a.d.ts'))).toEqual(['type pkg', 'type ./b', 'asset ./theme.css']);
  });

  it('answers nothing for a file it cannot read', () => {
    expect(edgesOf(createMemoryIo(), 'missing.ts')).toEqual([]);
  });

  it('answers nothing for a file that vanishes between the check and the read', () => {
    const io = createMemoryIo().setFile(f('gone.ts'), `import './b';`);
    io.readText = () => {
      throw new Error('ENOENT: vanished');
    };
    expect(edgesOf(io, 'gone.ts')).toEqual([]);
  });

  it('gives every edge the file resolve() answers', () => {
    const io = createMemoryIo()
      .setFile(f('a.ts'), `import './b'; import '@org/ui'; import 'pkg'; import './gone';`)
      .setFile(f('b.ts'), '')
      .setFile(f('libs/ui/index.ts'), '');
    const navigator = createTypescriptNavigator(io, context());
    const scope = { aliases: { '@org/ui': [f('libs/ui/index.ts')] } };
    const edges = navigator.imports(f('a.ts'), scope);
    expect(edges.map(e => e.file)).toEqual([f('b.ts'), f('libs/ui/index.ts'), null, null]);
    for (const edge of edges) {
      expect(edge.file).toBe(navigator.resolve(edge.specifier, f('a.ts'), scope));
    }
  });
});

describe('createTypescriptNavigator: imports of an installed JavaScript file', () => {
  const PKG = 'node_modules/pkg';
  const edgesOfText = (file: string, text: string) =>
    kinds(edgesOf(createMemoryIo().setFile(f(file), text), file));

  // ts.preProcessFile loses the import in the first two, and real packages hold both.
  it.each([
    ['after a regex with a backtick', "const r = /`/;\nimport 'dep';\nconst s = /`/;", ['dep']],
    ['in a namespace re-export', `export * as ns from 'dep';`, ['dep']],
    [
      'in a dynamic import',
      `const load = () => import('dep', { with: { type: 'json' } });`,
      ['dep'],
    ],
    ['with a computed argument', `import('dep' + name);`, []],
    ['after a byte order mark', `\uFEFFimport 'dep';`, ['dep']],
    ['in source order', `import{a as b}from'dep-b';export{c}from'dep';`, ['dep-b', 'dep']],
    ['next to a require() call', `import 'dep'; require('cjs-dep');`, ['dep', 'cjs-dep']],
    ['next to a split require() call', `require /**/ ('cjs-dep');`, ['cjs-dep']],
    ['next to an optional require() call', `require?.('cjs-dep');`, ['cjs-dep']],
    ['in a file the lexer rejects', `let a = ) ; import 'dep';`, ['dep']],
  ])('reads an import %s', (_, text, expected) => {
    expect(edgesOfText(`${PKG}/a.mjs`, text)).toEqual(expected.map(name => `value ${name}`));
  });

  // TypeScript does not read this form, so the name shows that the lexer read the file.
  it.each(['js', 'mjs', 'cjs'])('lexes a .%s file that only mentions require', ext => {
    const text = `// no require here\nimport source dep from 'dep';`;
    expect(edgesOfText(`${PKG}/a.${ext}`, text)).toEqual(['value dep']);
  });

  // The lexer takes the text of the element for a comment.
  it.each([`${PKG}/a.jsx`, 'src/a.js'])('parses %s, which may hold JSX', file => {
    expect(edgesOfText(file, `<a>http://x</a>; import('dep');`)).toEqual(['value dep']);
  });

  it('parses a workspace package linked into node_modules', () => {
    const io = createMemoryIo()
      .setFile(f('libs/ui/index.js'), `<p>Only image/* files</p>; import('dep'); /* */`)
      .setSymlink(f('node_modules/ui'), f('libs/ui'));
    expect(kinds(edgesOf(io, 'node_modules/ui/index.js'))).toEqual(['value dep']);
  });

  it('gives each edge its file and kind', () => {
    const io = createMemoryIo()
      .setFile(f(`${PKG}/a.js`), `import './b'; import './theme.css'; import 'dep';`)
      .setFile(f(`${PKG}/b.js`), '');
    expect(edgesOf(io, `${PKG}/a.js`)).toEqual([
      { specifier: './b', file: f(`${PKG}/b.js`), kind: 'value' },
      { specifier: './theme.css', file: null, kind: 'asset' },
      { specifier: 'dep', file: null, kind: 'value' },
    ]);
  });

  it('lists its `/// <reference>` directives as type edges', () => {
    const text = `/// <reference types="node" />\nimport 'dep';`;
    expect(edgesOfText(`${PKG}/a.js`, text)).toEqual(['type node', 'value dep']);
  });
});

describe('createTypescriptNavigator: resolve', () => {
  it('answers null for a bare specifier no alias matches, though it is installed', () => {
    const io = createMemoryIo()
      .setFile(f('node_modules/pkg/package.json'), JSON.stringify({ name: 'pkg', main: 'i.js' }))
      .setFile(f('node_modules/pkg/i.js'), '');
    expect(createTypescriptNavigator(io, context()).resolve('pkg', f('a.ts'), NONE)).toBeNull();
  });

  it('resolves through a wildcard alias of the scope', () => {
    const io = createMemoryIo().setFile(f('libs/ui/src/index.ts'), '');
    const scope = { aliases: { '@org/*': [f('libs/*/src')] } };
    expect(createTypescriptNavigator(io, context()).resolve('@org/ui', f('a.ts'), scope)).toBe(
      f('libs/ui/src/index.ts')
    );
  });

  it('answers null for a package an alias pattern matches but no alias target holds', () => {
    const io = createMemoryIo()
      .setFile(f('libs/ui/index.ts'), '')
      .setFile(f('node_modules/@org/ds/package.json'), JSON.stringify({ name: '@org/ds' }))
      .setFile(f('node_modules/@org/ds/index.js'), '');
    const navigator = createTypescriptNavigator(io, context());
    const scope = { aliases: { '@org/*': [f('libs/*')] } };
    expect(navigator.resolve('@org/ds', f('a.ts'), scope)).toBeNull();
    expect(navigator.resolve('@org/ui', f('a.ts'), scope)).toBe(f('libs/ui/index.ts'));
  });

  it('answers null for an installed package under a catch-all alias', () => {
    const io = createMemoryIo()
      .setFile(f('src/app/x.ts'), '')
      .setFile(f('node_modules/rxjs/package.json'), JSON.stringify({ name: 'rxjs' }))
      .setFile(f('node_modules/rxjs/index.js'), '');
    const navigator = createTypescriptNavigator(io, context());
    const scope = { aliases: { '*': [f('src/*')] } };
    expect(navigator.resolve('rxjs', f('a.ts'), scope)).toBeNull();
    expect(navigator.resolve('app/x', f('a.ts'), scope)).toBe(f('src/app/x.ts'));
  });

  it('answers null for a package that imports its own name', () => {
    const io = createMemoryIo()
      .setFile(
        f('node_modules/react/package.json'),
        JSON.stringify({
          name: 'react',
          exports: { '.': './index.js', './jsx-runtime': './rt.js' },
        })
      )
      .setFile(f('node_modules/react/index.js'), '')
      .setFile(f('node_modules/react/rt.js'), '');
    expect(
      createTypescriptNavigator(io, context()).resolve('react', f('node_modules/react/rt.js'), NONE)
    ).toBeNull();
  });

  it('resolves an alias whose target lies in node_modules to that file', () => {
    const io = createMemoryIo().setFile(f('node_modules/@org/ds/src/index.ts'), '');
    const scope = { aliases: { '@org/ds': [f('node_modules/@org/ds/src/index.ts')] } };
    expect(createTypescriptNavigator(io, context()).resolve('@org/ds', f('a.ts'), scope)).toBe(
      f('node_modules/@org/ds/src/index.ts')
    );
  });

  it('resolves a bare specifier against the baseUrl of tsConfig', () => {
    const io = withCompilerOptions(createMemoryIo().setFile(f('src/app/x.ts'), ''), {
      baseUrl: '.',
    });
    const navigator = createTypescriptNavigator(io, context({ tsConfig: TSCONFIG }));
    expect(navigator.resolve('src/app/x', f('src/main.ts'), NONE)).toBe(f('src/app/x.ts'));
  });

  it('resolves a bare specifier against the baseUrl of the alias file without a tsConfig', () => {
    const io = withCompilerOptions(createMemoryIo().setFile(f('src/app/feature.ts'), ''), {
      baseUrl: 'src',
    });
    const navigator = createTypescriptNavigator(io, context({ aliasSource: TSCONFIG }));
    expect(navigator.resolve('app/feature', f('src/main.ts'), NONE)).toBe(f('src/app/feature.ts'));
  });

  // No tsconfig of the app compiles an installed file, so the app's baseUrl does not apply there.
  it("answers null for an installed file's bare import the app's baseUrl also holds; the app's own file still resolves it", () => {
    const io = withCompilerOptions(
      createMemoryIo()
        .setFile(f('src/utils/index.ts'), '')
        .setFile(f('node_modules/pkg/package.json'), JSON.stringify({ name: 'pkg' }))
        .setFile(f('node_modules/pkg/index.js'), "import 'utils';"),
      { baseUrl: 'src' }
    );
    const navigator = createTypescriptNavigator(
      io,
      context({ tsConfig: TSCONFIG, aliasSource: TSCONFIG })
    );
    expect(navigator.resolve('utils', f('node_modules/pkg/index.js'), NONE)).toBeNull();
    expect(navigator.resolve('utils', f('src/main.ts'), NONE)).toBe(f('src/utils/index.ts'));
  });

  it('resolves a package.json imports specifier', () => {
    const io = withCompilerOptions(
      createMemoryIo()
        .setFile(f('package.json'), JSON.stringify({ imports: { '#lib': './src/lib/x.ts' } }))
        .setFile(f('src/lib/x.ts'), ''),
      { module: 'esnext', moduleResolution: 'bundler' }
    );
    const navigator = createTypescriptNavigator(io, context({ tsConfig: TSCONFIG }));
    expect(navigator.resolve('#lib', f('src/main.ts'), NONE)).toBe(f('src/lib/x.ts'));
  });

  it.each([
    ['./lib.js', 'lib.ts', []],
    ['./lib.mjs', 'lib.mts', []],
    ['./lib.cjs', 'lib.cts', []],
    ['./lib.jsx', 'lib.tsx', []],
    ['./lib.js', 'lib.ts', ['lib.js']],
    ['./lib.js', 'lib.js', []],
  ])('resolves %s to %s, with %j beside it', (specifier, file, beside) => {
    const io = createMemoryIo();
    for (const name of [file, ...beside]) io.setFile(f(name), '');
    expect(createTypescriptNavigator(io, context()).resolve(specifier, f('a.ts'), NONE)).toBe(
      f(file)
    );
  });

  // Core follows it to the script, for every provider alike.
  it.each([
    ['./lib', 'lib.js', 'lib.d.ts'],
    ['./lib.js', 'lib.js', 'lib.d.ts'],
    ['./lib.mjs', 'lib.mjs', 'lib.d.mts'],
    ['./lib.cjs', 'lib.cjs', 'lib.d.cts'],
  ])('names for %s the declaration file beside the script %s', (specifier, script, declaration) => {
    const io = createMemoryIo().setFile(f(script), '').setFile(f(declaration), '');
    expect(createTypescriptNavigator(io, context()).resolve(specifier, f('a.ts'), NONE)).toBe(
      f(declaration)
    );
  });

  // The ng-packagr layout behind a tsconfig `paths` alias into dist: no script beside index.d.ts.
  it('names the declaration file the package.json of an alias target types', () => {
    const io = createMemoryIo()
      .setFile(f('dist/lib/package.json'), JSON.stringify({ typings: './index.d.ts' }))
      .setFile(f('dist/lib/index.d.ts'), '')
      .setFile(f('dist/lib/sub/index.d.ts'), '');
    const navigator = createTypescriptNavigator(io, context());
    const scope = {
      aliases: { '@org/lib': [f('dist/lib')], '@org/lib/*': [f('dist/lib/*')] },
    };
    expect(navigator.resolve('@org/lib', f('src/a.ts'), scope)).toBe(f('dist/lib/index.d.ts'));
    expect(navigator.resolve('@org/lib/sub', f('src/a.ts'), scope)).toBe(
      f('dist/lib/sub/index.d.ts')
    );
  });

  it('resolves from a file that does not exist', () => {
    const io = createMemoryIo().setFile(f('lib/index.ts'), '');
    expect(createTypescriptNavigator(io, context()).resolve('./lib', f('__none__.ts'), NONE)).toBe(
      f('lib/index.ts')
    );
  });
});

describe('createTypescriptNavigator: aliases', () => {
  it('reads aliasSource once, up front', () => {
    const io = createMemoryIo().setFile(
      TSCONFIG,
      JSON.stringify({ compilerOptions: { paths: { '@a': ['a/index.ts'] } } })
    );
    const navigator = createTypescriptNavigator(io, context({ aliasSource: TSCONFIG }));
    io.setFile(TSCONFIG, '{}');
    expect(navigator.aliases()).toEqual({ '@a': [f('a/index.ts')] });
  });

  it('answers no aliases without an alias file', () => {
    expect(createTypescriptNavigator(createMemoryIo(), context()).aliases()).toEqual({});
  });
});

describe('typescriptNavigator', () => {
  it('rejects when the extends target of the alias file is missing', async () => {
    const io = createMemoryIo().setFile(TSCONFIG, JSON.stringify({ extends: './missing.json' }));
    expect(() => createTypescriptNavigator(io, context({ aliasSource: TSCONFIG }))).toThrow(
      /Could not resolve the extends chain/
    );
    await expect(
      typescriptNavigator(context({ aliasSource: f('no-such-dir/tsconfig.json') }))
    ).rejects.toThrow(/Could not parse/);
  });
});

describe('createTypescriptNavigator: repeated lookups', () => {
  it.each(['./x', 'lib'])('asks the disk once per scope for %s, and again in a new one', name => {
    const io = createMemoryIo().setFile(f('x/index.ts'), '');
    const isFile = vi.spyOn(io, 'isFile');
    const navigator = createTypescriptNavigator(io, context());
    const aliases = { lib: [f('x')] };
    const scope = { aliases };
    expect(navigator.resolve(name, f('a.ts'), scope)).toBe(f('x/index.ts'));

    isFile.mockClear();
    navigator.resolve(name, f('a.ts'), scope);
    expect(isFile).not.toHaveBeenCalled();

    io.setFile(f('x.ts'), '');
    expect(navigator.resolve(name, f('a.ts'), { aliases })).toBe(f('x.ts'));
  });

  // `#x` is the package's own import. Under `node` resolution the app has no such import, but
  // TypeScript's cache would hand it the answer found for the package, which is looked up as
  // `bundler`.
  it('does not answer a workspace file with what an installed file got', () => {
    const io = withCompilerOptions(createMemoryIo(), { moduleResolution: 'node' })
      .setFile(f('node_modules/pkg/package.json'), '{"name":"pkg","imports":{"#x":"lib"}}')
      .setFile(f('libs/lib/index.ts'), '');
    const navigator = createTypescriptNavigator(io, context({ tsConfig: TSCONFIG }));
    const scope = { aliases: { lib: [f('libs/lib')] } };
    expect(navigator.resolve('#x', f('node_modules/pkg/index.js'), scope)).toBe(
      f('libs/lib/index.ts')
    );
    expect(navigator.resolve('#x', f('app/main.ts'), scope)).toBeNull();
  });
});
