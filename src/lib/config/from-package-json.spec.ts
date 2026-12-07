import { describe, expect, it } from 'vitest';
import { fromPackageJson, share, shareAll } from './from-package-json.js';
import { withNativeFederation } from './with-native-federation.js';
import { MIGRATION_GUIDE } from './migration-guide.js';

const thrown = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('did not throw');
};

describe('fromPackageJson()', () => {
  it('records its calls as plain data', () => {
    const shared = fromPackageJson({ singleton: true }, 'apps/shell')
      .only(['a'])
      .skip(['b'])
      .patch(['c'], { pool: 'p' })
      .override({ d: { singleton: false } })
      .get();

    expect(shared).toEqual({
      packages: {
        base: { singleton: true },
        ops: [
          { kind: 'only', names: ['a'] },
          { kind: 'skip', names: ['b'] },
          { kind: 'patch', names: ['c'], cfg: { pool: 'p' } },
          { kind: 'override', packages: { d: { singleton: false } } },
        ],
        projectPaths: ['apps/shell'],
      },
      custom: {},
    });
    expect(JSON.parse(JSON.stringify(shared))).toEqual(shared);
  });

  it('defaults to strict singletons built per package, read from the workspace root', () => {
    expect(fromPackageJson().get().packages).toEqual({
      base: { singleton: true, strictVersion: true, requiredVersion: 'auto', build: 'package' },
      ops: [],
      projectPaths: ['.'],
    });
  });

  it('takes several projectPaths', () => {
    expect(fromPackageJson({}, ['.', 'libs/a']).get().packages).toMatchObject({
      projectPaths: ['.', 'libs/a'],
    });
  });

  it('gives two chains from one base their own calls', () => {
    const base = fromPackageJson();
    const only = base.only(['a']);
    const skip = base.skip(['b']);

    const ops = (builder: typeof base) =>
      (builder.get().packages as { ops: Array<{ kind: string }> }).ops.map(op => op.kind);
    expect([ops(base), ops(only), ops(skip)]).toEqual([[], ['only'], ['skip']]);
  });

  it('hands out a copy that changing does not reach the builder', () => {
    const builder = fromPackageJson().only(['a']);
    (builder.get().packages as { ops: unknown[] }).ops.push({ kind: 'skip', names: ['x'] });

    expect(builder.get()).toEqual(fromPackageJson().only(['a']).get());
  });

  // .get() stays optional: withNativeFederation calls it.
  it('declares the same config as its .get() result', () => {
    const builder = fromPackageJson().only(['a']).override({ b: {} });

    expect(withNativeFederation({ shared: builder })).toEqual(
      withNativeFederation({ shared: builder.get() })
    );
  });
});

describe('removed forms', () => {
  it.each([
    ['shareAll()', () => shareAll({}), 'shared: fromPackageJson(cfg)', '#shared'],
    [
      'share()',
      () => share({}),
      'shared: fromPackageJson(cfg).only([...]).override({...})',
      '#share',
    ],
    [
      'fromPackageJson().filter()',
      () => (fromPackageJson() as unknown as { filter(p: string[]): unknown }).filter(['a']),
      'fromPackageJson().only([...])',
      '#filter',
    ],
  ])('%s throws, naming its v5 form and the migration guide', (removed, run, form, anchor) => {
    const message = thrown(run);

    expect(message).toContain(`${removed} was removed in v5`);
    expect(message).toContain(`Use ${form}.`);
    expect(message).toContain(`${MIGRATION_GUIDE}${anchor}`);
  });
});
