import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { followingDeclarations } from './declaration-script.js';
import { createPackageJsonRepository } from '../io/package-json-repository.js';
import { createMemoryIo, type MemoryIo } from '../io/__test-helpers__/memory-io.js';
import type {
  AnalysisSession,
  ImportEdge,
  ModuleAnalyzer,
} from '../../domain/core/analyzer.contract.js';

const f = (p: string) => path.join(path.resolve('/ws'), p);

// An analyzer that answers every specifier with the file of that name.
const following = (io: MemoryIo, platform: 'browser' | 'node' = 'browser') =>
  followingDeclarations(
    { io, repo: createPackageJsonRepository(io) },
    {
      aliases: () => ({ '@a': [f('a.ts')] }),
      resolver: () => specifier => (specifier === 'pkg' ? null : f(specifier)),
      imports: () => [
        { specifier: 'lib.d.ts', kind: 'value' },
        { specifier: 'pkg', kind: 'type' },
      ],
      session: () => ({ exports: () => null }),
    },
    platform
  );

const scriptOf = (io: MemoryIo, file: string, platform?: 'browser' | 'node') =>
  following(io, platform).resolver({})(file, f('a.ts'));

// The ng-packagr layout: no script beside index.d.ts.
const builtLib = (pkg: object, bom = '') =>
  createMemoryIo()
    .setFile(f('dist/lib/package.json'), bom + JSON.stringify(pkg))
    .setFile(f('dist/lib/index.d.ts'), '')
    .setFile(f('dist/lib/lib/x.d.ts'), '')
    .setFile(f('dist/lib/sub/index.d.ts'), '')
    .setFile(f('dist/lib/fesm2022/org-lib.mjs'), '')
    .setFile(f('dist/lib/fesm2022/org-lib-sub.mjs'), '');

describe('followingDeclarations', () => {
  // On a disk that ignores case; the names on disk are all lower case.
  it.each([
    ['the script', { types: './types/index.d.ts', module: './Esm/index.mjs' }, 'types'],
    ['the declaration', { types: './Types/index.d.ts', module: './esm/index.mjs' }, 'Types'],
  ])('finds the script when package.json spells %s in another case', (_, pkg, types) => {
    const io = createMemoryIo({ caseInsensitive: true })
      .setFile(f('lib/package.json'), JSON.stringify(pkg))
      .setFile(f('lib/types/index.d.ts'), '')
      .setFile(f('lib/esm/index.mjs'), '');
    expect(scriptOf(io, `lib/${types}/index.d.ts`)).toBe(f('lib/esm/index.mjs'));
  });

  it.each([
    ['lib.d.ts', 'lib.js'],
    ['lib.d.mts', 'lib.mjs'],
    ['lib.d.cts', 'lib.cjs'],
  ])('names for %s the script beside it, %s', (declaration, script) => {
    const io = createMemoryIo().setFile(f(declaration), '').setFile(f(script), '');
    expect(scriptOf(io, declaration)).toBe(f(script));
  });

  it.each([
    ['./lib/index.js', 'lib/index.js'],
    ['./lib/index', 'lib/index.js'],
    ['./lib', 'lib/index.js'],
    [undefined, 'index.js'],
  ])('follows a package.json with `main` %s to %s', (main, script) => {
    const io = createMemoryIo()
      .setFile(f('p/package.json'), JSON.stringify({ types: './types/index.d.ts', main }))
      .setFile(f('p/types/index.d.ts'), '')
      .setFile(f(`p/${script}`), '');
    expect(scriptOf(io, 'p/types/index.d.ts')).toBe(f(`p/${script}`));
  });

  it('leaves a script, a declaration without one, and a package as they are', () => {
    const io = createMemoryIo().setFile(f('a.ts'), '').setFile(f('only-types.d.ts'), '');
    expect(scriptOf(io, 'a.ts')).toBe(f('a.ts'));
    expect(scriptOf(io, 'only-types.d.ts')).toBe(f('only-types.d.ts'));
    expect(scriptOf(io, 'pkg')).toBeNull();
  });

  it('leaves the edges and the aliases as they are', () => {
    const analyzer = following(createMemoryIo());
    expect(analyzer.imports(f('a.ts'))).toEqual<ImportEdge[]>([
      { specifier: 'lib.d.ts', kind: 'value' },
      { specifier: 'pkg', kind: 'type' },
    ]);
    expect(analyzer.aliases(f('tsconfig.json'))).toEqual({ '@a': [f('a.ts')] });
  });

  it('takes an analyzer that is a class instance, and passes every member on', () => {
    class ClassAnalyzer implements ModuleAnalyzer {
      private readonly names = new Map([['X', 'x']]);
      aliases() {
        return { '@a': [f('a.ts')] };
      }
      resolver() {
        return (specifier: string) => f(specifier);
      }
      imports(): ImportEdge[] {
        return [{ specifier: 'lib.d.ts', kind: 'value' }];
      }
      session(): AnalysisSession {
        return { exports: () => this.names };
      }
    }
    const io = createMemoryIo().setFile(f('lib.d.ts'), '').setFile(f('lib.js'), '');
    const deps = { io, repo: createPackageJsonRepository(io) };
    const analyzer = followingDeclarations(deps, new ClassAnalyzer(), 'browser');
    expect(analyzer.aliases(f('tsconfig.json'))).toEqual({ '@a': [f('a.ts')] });
    expect(analyzer.resolver({})('lib.d.ts', f('a.ts'))).toBe(f('lib.js'));
    expect(analyzer.imports(f('a.ts'))[0]?.specifier).toBe('lib.d.ts');
    const session = analyzer.session([], () => null);
    expect(session.exports(f('a.ts'), { complete: true })?.get('X')).toBe('x');
  });

  it('names the script the package.json exports for a declaration file without one beside it', () => {
    const io = builtLib({
      typings: './index.d.ts',
      exports: {
        './package.json': { default: './package.json' },
        '.': { types: './index.d.ts', default: './fesm2022/org-lib.mjs' },
        './sub': { types: './sub/index.d.ts', default: './fesm2022/org-lib-sub.mjs' },
      },
    });
    expect(scriptOf(io, 'dist/lib/index.d.ts')).toBe(f('dist/lib/fesm2022/org-lib.mjs'));
    expect(scriptOf(io, 'dist/lib/sub/index.d.ts')).toBe(f('dist/lib/fesm2022/org-lib-sub.mjs'));
    // No entry's types name it, so the declaration file stays.
    expect(scriptOf(io, 'dist/lib/lib/x.d.ts')).toBe(f('dist/lib/lib/x.d.ts'));
  });

  it('names `module`, then `main`, for the declaration file `types` names when there is no exports', () => {
    const withModule = builtLib({
      types: './index.d.ts',
      module: './fesm2022/org-lib.mjs',
      main: './missing.js',
    });
    expect(scriptOf(withModule, 'dist/lib/index.d.ts')).toBe(f('dist/lib/fesm2022/org-lib.mjs'));
    const withMain = builtLib({ types: './index.d.ts', main: './fesm2022/org-lib.mjs' });
    expect(scriptOf(withMain, 'dist/lib/index.d.ts')).toBe(f('dist/lib/fesm2022/org-lib.mjs'));
  });

  it('reads a package.json that starts with a byte order mark', () => {
    const io = builtLib({ typings: './index.d.ts', module: './fesm2022/org-lib.mjs' }, '\uFEFF');
    expect(scriptOf(io, 'dist/lib/index.d.ts')).toBe(f('dist/lib/fesm2022/org-lib.mjs'));
  });

  it('keeps the declaration file when its package.json does not parse', () => {
    const io = builtLib({}).setFile(f('dist/lib/package.json'), '{');
    expect(scriptOf(io, 'dist/lib/index.d.ts')).toBe(f('dist/lib/index.d.ts'));
  });

  it('reads the exports with the platform conditions', () => {
    const io = builtLib({
      exports: {
        '.': {
          types: './index.d.ts',
          node: './fesm2022/org-lib-sub.mjs',
          browser: './fesm2022/org-lib.mjs',
        },
      },
    });
    const file = 'dist/lib/index.d.ts';
    expect(scriptOf(io, file, 'browser')).toBe(f('dist/lib/fesm2022/org-lib.mjs'));
    expect(scriptOf(io, file, 'node')).toBe(f('dist/lib/fesm2022/org-lib-sub.mjs'));
  });
});
