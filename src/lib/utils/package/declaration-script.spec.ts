import { describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { standInAnalyzer } from '../../config/__test-helpers__/stand-in-analyzer.js';
import { followingDeclarations } from './declaration-script.js';
import { createPackageJsonRepository } from '../io/package-json-repository.js';
import { createMemoryIo, type MemoryIo } from '../io/__test-helpers__/memory-io.js';
import type {
  ExportEntry,
  ImportEdge,
  ModuleAnalyzer,
} from '../../domain/core/analyzer.contract.js';

const f = (p: string) => path.join(path.resolve('/ws'), p);

// An analyzer that answers every specifier with the file of that name.
const following = (io: MemoryIo) =>
  followingDeclarations(
    { io, repo: createPackageJsonRepository(io) },
    {
      aliases: () => ({ '@a': [f('a.ts')] }),
      resolver: () => specifier => (specifier === 'pkg' ? null : f(specifier)),
      imports: () => [
        { specifier: 'lib.d.ts', kind: 'value' },
        { specifier: 'pkg', kind: 'type' },
      ],
      exports: () => null,
      onlyForwards: () => false,
    }
  );

const scriptOf = (io: MemoryIo, file: string, platform?: 'browser' | 'node') =>
  following(io).resolver({}, platform)(file, f('a.ts'));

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

  // One `realpath` or more per import: a package can have thousands of files.
  it.each([
    ['workspace code', undefined, 1],
    ['a package', 'browser' as const, 0],
  ])('asks for the letter case of a file of %s', (_, platform, times) => {
    const io = createMemoryIo().setFile(f('a.js'), '');
    const realpathNative = vi.spyOn(io, 'realpathNative');
    expect(scriptOf(io, 'a.js', platform)).toBe(f('a.js'));
    expect(realpathNative).toHaveBeenCalledTimes(times);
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
      private readonly names = [{ name: 'X', local: 'x' }];
      aliases() {
        return { '@a': [f('a.ts')] };
      }
      resolver() {
        return (specifier: string) => f(specifier);
      }
      imports(): ImportEdge[] {
        return [{ specifier: 'lib.d.ts', kind: 'value' }];
      }
      exports(): readonly ExportEntry[] {
        return this.names;
      }
      onlyForwards() {
        return this.names.length === 1;
      }
    }
    const io = createMemoryIo().setFile(f('lib.d.ts'), '').setFile(f('lib.js'), '');
    const deps = { io, repo: createPackageJsonRepository(io) };
    const analyzer = followingDeclarations(deps, new ClassAnalyzer());
    expect(analyzer.aliases(f('tsconfig.json'))).toEqual({ '@a': [f('a.ts')] });
    expect(analyzer.resolver({})('lib.d.ts', f('a.ts'))).toBe(f('lib.js'));
    expect(analyzer.imports(f('a.ts'))[0]?.specifier).toBe('lib.d.ts');
    expect(analyzer.exports(f('a.ts'))).toEqual([{ name: 'X', local: 'x' }]);
    expect(analyzer.onlyForwards(f('a.ts'))).toBe(true);
  });

  it('names the script the package.json exports for a declaration file without one beside it', () => {
    const io = builtLib({
      typings: './index.d.ts',
      exports: {
        './internal': null,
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

describe("followingDeclarations: a package's own `#name`", () => {
  const own = (dir: string, imports: unknown) => {
    const io = createMemoryIo().setFile(f(`${dir}/package.json`), JSON.stringify({ imports }));
    for (const file of [
      'n.js',
      'b.js',
      'd.js',
      'w/x.js',
      'src.ts',
      'e.d.ts',
      'e.js',
      'e-b.js',
      't.css',
    ]) {
      io.setFile(f(`${dir}/${file}`), '');
    }
    return io;
  };
  const resolved = (
    io: MemoryIo,
    from: string,
    { name = '#x', platform = 'browser' as 'browser' | 'node', aliases = {} } = {}
  ) =>
    followingDeclarations(
      { io, repo: createPackageJsonRepository(io) },
      standInAnalyzer(io)
    ).resolver(aliases, platform)(name, f(from));

  it.each([
    ['browser', 'b.js'],
    ['node', 'n.js'],
    [undefined, 'b.js'],
  ] as const)('reads the conditions for platform %s', (platform, file) => {
    const io = own('lib', { '#x': { node: './n.js', browser: './b.js', default: './d.js' } });
    expect(resolved(io, 'lib/index.js', { platform })).toBe(f(`lib/${file}`));
  });

  it.each([
    ['a wildcard', { '#w/*': './w/*.js' }, '#w/x', 'w/x.js'],
    ['source spelled as its script', { '#x': './src.js' }, '#x', 'src.ts'],
    [
      'the script, not the `types`',
      { '#x': { types: './e.d.ts', default: './e-b.js' } },
      '#x',
      'e-b.js',
    ],
    ['no key for the name', { '#y': './d.js' }, '#x', null],
    ['a null target', { '#w/*': './w/*.js', '#w/x': null }, '#w/x', null],
    ['another package', { '#x': 'dep' }, '#x', null],
    ['a stylesheet', { '#x': './t.css' }, '#x', null],
    ['no map', undefined, '#x', null],
    ['a string for a map', './d.js', '#x', null],
  ])('reads %s', (_, imports, name, file) => {
    expect(resolved(own('lib', imports), 'lib/index.js', { name })).toBe(file && f(`lib/${file}`));
  });

  // An analyzer answers for the browser; core knows the platform of a shared package.
  it('reads the `#name` of a shared package before it asks the analyzer', () => {
    const io = own('lib', { '#x': './d.js' });
    const { resolver } = followingDeclarations(
      { io, repo: createPackageJsonRepository(io) },
      { ...standInAnalyzer(io), resolver: () => () => f('lib/n.js') }
    );
    expect(resolver({}, 'node')('#x', f('lib/index.js'))).toBe(f('lib/d.js'));
    expect(resolver({})('#x', f('lib/index.js'))).toBe(f('lib/n.js'));
  });

  it('lets a tsconfig alias win', () => {
    const io = own('lib', { '#x': './d.js' });
    const { resolver } = followingDeclarations(
      { io, repo: createPackageJsonRepository(io) },
      standInAnalyzer(io)
    );
    expect(resolver({ '#x': [f('lib/n.js')] })('#x', f('lib/index.js'))).toBe(f('lib/n.js'));
  });

  it.each(['{}', '{oops', 'null'])('stops at the nearest package.json, here %s', manifest => {
    const io = own('lib', { '#x': './d.js' }).setFile(f('lib/sub/package.json'), manifest);
    expect(resolved(io, 'lib/sub/index.js')).toBeNull();
  });
});

describe("a package's own `#name`, on a disk that ignores case", () => {
  // On disk everything is lower case.
  const disk = (dir: string, imports: object, pkg = {}) =>
    ['a.js', 'x.d.ts', 'esm/x.js', 'types/x.d.ts', 'src.ts'].reduce(
      (io, file) => io.setFile(f(`${dir}/${file}`), ''),
      createMemoryIo({ caseInsensitive: true }).setFile(
        f(`${dir}/package.json`),
        JSON.stringify({ imports, ...pkg })
      )
    );
  const ask = (io: MemoryIo, from: string, name = '#x') =>
    followingDeclarations(
      { io, repo: createPackageJsonRepository(io) },
      standInAnalyzer(io)
    ).resolver({})(name, f(from));

  it.each(['node_modules/lib', 'node_modules/@org/lib'])(
    'spells the file as on disk, in %s',
    dir => {
      const io = disk(
        dir,
        {
          '#x': './Esm/X.js',
          '#w/*': './Esm/*.js',
          '#s': './SRC.js',
          '#d': './Types/X.d.ts',
        },
        { types: './Types/X.d.ts', module: './ESM/x.js' }
      );
      expect(ask(io, `${dir}/a.js`)).toBe(f(`${dir}/esm/x.js`));
      expect(ask(io, `${dir}/a.js`, '#w/X')).toBe(f(`${dir}/esm/x.js`));
      expect(ask(io, `${dir}/a.js`, '#s')).toBe(f(`${dir}/src.ts`));
      expect(ask(io, `${dir}/a.js`, '#d')).toBe(f(`${dir}/esm/x.js`));
    }
  );

  it('also from an importer in another case', () => {
    const io = disk('lib', { '#x': './Esm/X.js' });
    expect(ask(io, 'LIB/A.js')).toBe(f('lib/esm/x.js'));
  });
});
