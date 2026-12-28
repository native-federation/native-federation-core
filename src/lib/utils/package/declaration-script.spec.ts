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
const SCOPE = { aliases: {} };

// An analyzer that answers every specifier with the file of that name.
const following = (io: MemoryIo, platform: 'browser' | 'node' = 'browser') =>
  followingDeclarations(
    { io, repo: createPackageJsonRepository(io) },
    {
      aliases: () => ({ '@a': [f('a.ts')] }),
      resolve: specifier => (specifier === 'pkg' ? null : f(specifier)),
      imports: () => [
        { specifier: 'lib.d.ts', file: f('lib.d.ts'), kind: 'value' },
        { specifier: 'pkg', file: null, kind: 'type' },
      ],
      session: () => ({ exports: () => null }),
    },
    platform
  );

const scriptOf = (io: MemoryIo, file: string, platform?: 'browser' | 'node') =>
  following(io, platform).resolve(file, f('a.ts'), SCOPE);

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

  it('follows the file of every edge, and keeps the rest of the edge and the aliases', () => {
    const io = createMemoryIo().setFile(f('lib.d.ts'), '').setFile(f('lib.js'), '');
    const analyzer = following(io);
    expect(analyzer.imports(f('a.ts'), SCOPE)).toEqual<ImportEdge[]>([
      { specifier: 'lib.d.ts', file: f('lib.js'), kind: 'value' },
      { specifier: 'pkg', file: null, kind: 'type' },
    ]);
    expect(analyzer.aliases(f('tsconfig.json'))).toEqual({ '@a': [f('a.ts')] });
  });

  it('takes an analyzer that is a class instance, and passes every member on', () => {
    class ClassAnalyzer implements ModuleAnalyzer {
      private readonly names = new Map([['X', 'x']]);
      aliases() {
        return { '@a': [f('a.ts')] };
      }
      resolve(specifier: string) {
        return f(specifier);
      }
      imports(): ImportEdge[] {
        return [{ specifier: 'lib.d.ts', file: this.resolve('lib.d.ts'), kind: 'value' }];
      }
      session(): AnalysisSession {
        return { exports: () => this.names };
      }
    }
    const io = createMemoryIo().setFile(f('lib.d.ts'), '').setFile(f('lib.js'), '');
    const deps = { io, repo: createPackageJsonRepository(io) };
    const analyzer = followingDeclarations(deps, new ClassAnalyzer(), 'browser');
    expect(analyzer.aliases(f('tsconfig.json'))).toEqual({ '@a': [f('a.ts')] });
    expect(analyzer.resolve('lib.d.ts', f('a.ts'), SCOPE)).toBe(f('lib.js'));
    expect(analyzer.imports(f('a.ts'), SCOPE)[0]?.file).toBe(f('lib.js'));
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
