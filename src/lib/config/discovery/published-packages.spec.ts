import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { alwaysPublished, classify, isPublished, publishedPackages } from './published-packages.js';
import { createMemoryIo, type MemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../../utils/io/package-json-repository.js';
import type {
  NormalizedSecondaries,
  NormalizedSharedDependenciesConfig,
} from '../../domain/config/dependency-config.contract.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';
import { clustered, flattened, type FlatEntry } from '../__test-helpers__/shared-packages.js';

const WS = path.resolve('/ws');

const pkgJson = (name: string) => path.join(WS, 'node_modules', name, 'package.json');

// An installed package with an explicit `exports` map; every target file exists.
function install(io: MemoryIo, name: string, exports: Record<string, string>): MemoryIo {
  io.setFile(pkgJson(name), JSON.stringify({ name, version: '1.0.0', type: 'module', exports }));
  for (const target of Object.values(exports)) {
    if (!target.includes('*')) io.setFile(path.join(WS, 'node_modules', name, target), '');
  }
  return io;
}

const entry = (name: string, overrides: Partial<FlatEntry> = {}): FlatEntry => ({
  packageName: inferPackageFromSecondary(name),
  singleton: true,
  strictVersion: true,
  requiredVersion: '^1.0.0',
  version: '1.0.0',
  build: 'package',
  packageJson: pkgJson(name.split('/')[0]!),
  ...overrides,
});

const policy = (overrides: Partial<NormalizedSecondaries> = {}): NormalizedSecondaries => ({
  prune: true,
  include: [],
  exclude: [],
  ...overrides,
});

// The records of `shared`, each with its policy; a policy without an entry is a package whose
// entry points `exclude` left out.
function packages(
  shared: Record<string, FlatEntry>,
  secondaries: Record<string, NormalizedSecondaries> = {}
): NormalizedSharedDependenciesConfig {
  const records = clustered(shared);
  for (const [name, policy] of Object.entries(secondaries)) {
    const { packageName: _packageName, ...config } = entry(name);
    records[name] = { ...(records[name] ?? { ...config, entryPoints: {} }), secondaries: policy };
  }
  return records;
}

function publish(
  reached: string[],
  shared: Record<string, FlatEntry>,
  secondaries: Record<string, NormalizedSecondaries>,
  {
    io = createMemoryIo(),
    externals = [] as string[],
    platform = 'browser' as 'browser' | 'node',
  } = {}
) {
  const published = publishedPackages(
    { reached: new Set(reached), importers: new Map(reached.map(s => [s, 'src/main.ts'])) },
    packages(shared, secondaries),
    { io, repo: createPackageJsonRepository(io), externals, platform }
  );
  return { ...published, shared: flattened(published.shared) };
}

describe('isPublished', () => {
  it.each([
    ['a reached entry', 'p', {}, { entry: true, package: true }, true],
    ['an unreached entry', 'p/sub', {}, { entry: false, package: true }, false],
    [
      'an unreached entry under prune: false',
      'p/sub',
      { prune: false },
      { entry: false, package: true },
      true,
    ],
    [
      'prune: false on an unreached package',
      'p/sub',
      { prune: false },
      { entry: false, package: false },
      false,
    ],
    [
      'an included entry nothing reaches',
      'p/sub',
      { include: ['p/sub'] },
      { entry: false, package: false },
      true,
    ],
    // listSecondaries lists 'p/locales/de' only with glob: true; the pattern then publishes it.
    [
      'an entry a pattern include matches, nothing reaching it',
      'p/locales/de',
      { include: ['p/locales/*'] },
      { entry: false, package: false },
      true,
    ],
    [
      'an excluded entry that is reached',
      'p/sub',
      { exclude: ['p/sub'] },
      { entry: true, package: true },
      false,
    ],
    [
      'an entry both included and excluded',
      'p/sub',
      { include: ['p/sub'], exclude: ['*'] },
      { entry: false, package: true },
      false,
    ],
  ])('%s', (_title, specifier, overrides, reached, published) => {
    expect(isPublished(specifier, policy(overrides), reached)).toBe(published);
  });
});

describe('classify', () => {
  const scope = {
    externals: ['host-sdk'],
    shared: {
      p: entry('p'),
      'my-lib': entry('my-lib', {
        custom: { file: '/ws/x.js', esm: true },
      }),
    },
    secondaries: { p: policy(), q: policy() },
  };

  it.each([
    ['host-sdk/x', 'external'],
    ['my-lib', 'custom'],
    // A custom entry is one file: a subpath under its key is not one of its entry points.
    ['my-lib/sub', 'inline'],
    ['p', 'package'],
    ['q/sub', 'package'],
    ['other', 'inline'],
  ])('%s is %s', (specifier, kind) => {
    expect(
      classify(specifier, {
        externals: scope.externals,
        shared: packages(scope.shared, scope.secondaries),
      })
    ).toBe(kind);
  });
});

it('alwaysPublished lists custom prune: false entries and included ones', () => {
  const shared = {
    a: entry('a'),
    'a/sub': entry('a'),
    'my-lib': entry('my-lib', { prune: false }),
  };
  expect(alwaysPublished(packages(shared, { a: policy({ include: ['a/sub'] }) }))).toEqual([
    'a/sub',
    'my-lib',
  ]);
});

describe('publishedPackages', () => {
  it('publishes a reached package and prunes an unreached one', () => {
    const { shared } = publish(['keep'], { keep: entry('keep'), drop: entry('drop') }, {});

    expect(Object.keys(shared)).toEqual(['keep']);
  });

  it("keeps a published entry's config as it is", () => {
    const { packageName: _packageName, ...meta } = entry('keep', {
      singleton: false,
      requiredVersion: '~1.2.0',
    });

    expect(publish(['keep'], { keep: entry('keep', meta) }, {}).shared['keep']).toEqual(
      flattened(clustered({ keep: entry('keep', meta) }))['keep']
    );
  });

  it('does not change the shared map it reads', () => {
    const shared = { keep: entry('keep'), drop: entry('drop') };
    publish(['keep'], shared, {});

    expect(Object.keys(shared)).toEqual(['keep', 'drop']);
  });

  describe('prune: false', () => {
    const family = {
      '@ng/core': entry('@ng/core'),
      '@ng/core/rxjs-interop': entry('@ng/core'),
    };
    const keepAll = { '@ng/core': policy({ prune: false }) };

    it('keeps an unreached entry of a package that is reached', () => {
      const { shared } = publish(['@ng/core'], family, keepAll);

      expect(Object.keys(shared)).toEqual(['@ng/core', '@ng/core/rxjs-interop']);
    });

    it('keeps the main entry when only a secondary is reached', () => {
      const { shared } = publish(['@ng/core/rxjs-interop'], family, keepAll);

      expect(Object.keys(shared)).toEqual(['@ng/core', '@ng/core/rxjs-interop']);
    });

    // Without this, prune: false on every package would publish every dependency.
    it('drops a whole package nothing reaches', () => {
      const { shared } = publish(['rxjs'], { rxjs: entry('rxjs'), ...family }, keepAll);

      expect(Object.keys(shared)).toEqual(['rxjs']);
    });

    it('reads unscoped packages the same way', () => {
      const { shared } = publish(
        ['lodash/fp'],
        { lodash: entry('lodash'), 'lodash/fp': entry('lodash'), moment: entry('moment') },
        { lodash: policy({ prune: false }), moment: policy({ prune: false }) }
      );

      expect(Object.keys(shared)).toEqual(['lodash', 'lodash/fp']);
    });
  });

  it('publishes a reached entry point normalize did not list, after its package', () => {
    const io = install(createMemoryIo(), 'p', { '.': './index.js', './*': './dist/*.js' });
    io.setFile(path.join(WS, 'node_modules/p/dist/a.js'), '');

    const { shared } = publish(
      ['p', 'p/a', 'q'],
      { p: entry('p'), q: entry('q') },
      {
        p: policy(),
        q: policy(),
      },
      { io }
    );

    expect(Object.keys(shared)).toEqual(['p', 'p/a', 'q']);
    expect(shared['p/a']).toEqual(shared['p']);
  });

  it('records a reached excluded entry point and leaves it out', () => {
    const io = install(createMemoryIo(), 'p', { '.': './index.js', './a': './a.js' });

    const result = publish(
      ['p', 'p/a'],
      { p: entry('p') },
      { p: policy({ exclude: ['p/a'] }) },
      {
        io,
      }
    );

    expect(Object.keys(result.shared)).toEqual(['p']);
    expect(result.unpublished).toEqual({
      'p/a': { reason: 'excluded', importer: 'src/main.ts' },
    });
  });

  // The package stays shared, so the bundler leaves 'p' bare and the check names the reason.
  it('records a reached main entry its exclude leaves out, and publishes the rest', () => {
    const io = install(createMemoryIo(), 'p', { '.': './index.js', './http': './http.js' });

    const result = publish(
      ['p', 'p/http'],
      { 'p/http': entry('p/http') },
      { p: policy({ exclude: ['p'] }) },
      { io }
    );

    expect(Object.keys(result.shared)).toEqual(['p/http']);
    expect(result.unpublished).toEqual({ p: { reason: 'excluded', importer: 'src/main.ts' } });
  });

  it('keeps the record of a reached package that exclude emptied, with no entry point', () => {
    const io = install(createMemoryIo(), 'p', { '.': './index.js' });

    const result = publishedPackages(
      { reached: new Set(['p']), importers: new Map([['p', 'src/main.ts']]) },
      packages({}, { p: policy({ exclude: ['*', 'p'] }) }),
      { io, repo: createPackageJsonRepository(io), externals: [], platform: 'browser' }
    );

    expect(result.shared['p']).toMatchObject({ entryPoints: {} });
    expect(result.unpublished).toEqual({ p: { reason: 'excluded', importer: 'src/main.ts' } });
  });

  it('drops a package that exclude emptied when nothing reaches it', () => {
    const io = createMemoryIo();

    const result = publishedPackages(
      { reached: new Set(), importers: new Map() },
      packages({}, { p: policy({ exclude: ['p'] }) }),
      { io, repo: createPackageJsonRepository(io), externals: [], platform: 'browser' }
    );

    expect(result.shared).toEqual({});
  });

  it('records a reached entry point the exports do not export', () => {
    const io = install(createMemoryIo(), 'p', { '.': './index.js' });

    const result = publish(['p', 'p/a'], { p: entry('p') }, { p: policy() }, { io });

    expect(result.unpublished['p/a']).toEqual({ reason: 'unexported', importer: 'src/main.ts' });
  });

  // A type imported without `type` names a path with only a declaration: the compile drops it.
  it.each(['p/types/foo', 'p/x?raw'])('does not publish %s, which names no file', specifier => {
    const io = install(createMemoryIo(), 'p', { '.': './index.js', './*': './dist/*.js' })
      .setFile(path.join(WS, 'node_modules/p/dist/types/foo.d.ts'), '')
      .setFile(path.join(WS, 'node_modules/p/dist/x.js'), '');

    const result = publish(['p/x', specifier], { p: entry('p') }, { p: policy() }, { io });

    expect(Object.keys(result.shared)).toEqual(['p/x']);
    expect(result.unpublished).toEqual({
      [specifier]: { reason: 'unresolved', importer: 'src/main.ts' },
    });
  });

  // The config's platform picks the condition: `default: null` blocks the entry point but on node.
  it.each([
    ['node' as const, ['p', 'p/a'], undefined],
    ['browser' as const, ['p'], 'unexported'],
  ])('reads a reached entry point with the %s platform', (platform, names, reason) => {
    const io = install(createMemoryIo(), 'p', { '.': './index.js' })
      .setFile(
        pkgJson('p'),
        JSON.stringify({
          name: 'p',
          version: '1.0.0',
          exports: { '.': './index.js', './a': { node: './a.js', default: null } },
        })
      )
      .setFile(path.join(WS, 'node_modules/p/a.js'), '');

    const result = publish(['p', 'p/a'], { p: entry('p') }, { p: policy() }, { io, platform });

    expect(Object.keys(result.shared).sort()).toEqual(names);
    expect(result.unpublished['p/a']?.reason).toBe(reason);
  });

  it('publishes an included entry nothing reaches', () => {
    const { shared } = publish(
      [],
      { p: entry('p'), 'p/sub': entry('p') },
      {
        p: policy({ include: ['p/sub'] }),
      }
    );

    expect(Object.keys(shared)).toEqual(['p/sub']);
  });

  // rxjs with `{ prune: false, include: ['rxjs/ajax'] }` and no rxjs import: only ajax is published.
  it('publishes only the included entry of a prune: false package nothing reaches', () => {
    const { shared } = publish(
      [],
      { p: entry('p'), 'p/ajax': entry('p'), 'p/operators': entry('p') },
      { p: policy({ prune: false, include: ['p/ajax'] }) }
    );

    expect(Object.keys(shared)).toEqual(['p/ajax']);
    expect(shared['p/ajax']!.prune).toBe(false);
  });

  it('keeps a custom prune: false entry nothing reaches', () => {
    const custom = entry('x', {
      custom: { file: '/ws/x.js', esm: true },
      prune: false,
    });

    expect(Object.keys(publish([], { x: custom }, {}).shared)).toEqual(['x']);
  });

  // `shared` is a plain object: a reached name on Object.prototype is no shared package.
  it.each(['constructor', 'toString'])("does not take a reached '%s' for a package", name => {
    const result = publish(['p', name], { p: entry('p') }, { p: policy() });

    expect(Object.keys(result.shared)).toEqual(['p']);
    expect(result.unpublished).toEqual({});
  });

  it('publishes a reached custom entry and prunes an unreached one', () => {
    const custom = (file: string) => entry('x', { custom: { file, esm: true } });

    const { shared } = publish(['a'], { a: custom('/ws/a.js'), b: custom('/ws/b.js') }, {});

    expect(Object.keys(shared)).toEqual(['a']);
  });
});
