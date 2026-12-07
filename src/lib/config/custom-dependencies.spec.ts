import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { fromPackageJson } from './from-package-json.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { logger } from '../utils/logger.js';
import { flattened } from './__test-helpers__/shared-packages.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type {
  CustomDependencyConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';

afterEach(() => vi.restoreAllMocks());

const WS = path.resolve('/ws');
const LIB = { entryPoint: 'vendor/my-lib/index.js', version: '1.4.2' };

const workspace = (dependencies: Record<string, string> = {}): MemoryIo =>
  createMemoryIo().setFile(path.join(WS, 'package.json'), JSON.stringify({ dependencies }));

const resolve = (shared: FederationConfig['shared'], io = workspace()) =>
  flattened(
    resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      withNativeFederation({ shared }),
      WS
    ).shared
  );

const custom = (entries: Record<string, unknown>) =>
  resolve({ custom: entries as Record<string, CustomDependencyConfig> });

describe('a custom entry', () => {
  it('publishes its file under its key, starting from the defaults table', () => {
    expect(custom({ 'my-lib': LIB })['my-lib']).toEqual({
      singleton: true,
      strictVersion: true,
      requiredVersion: '~1.4.0',
      version: '1.4.2',
      packageInfo: {
        entryPoint: path.join(WS, 'vendor/my-lib/index.js'),
        version: '1.4.2',
        esm: false,
      },
      platform: 'browser',
      build: 'default',
    });
  });

  it('takes the config fields of a package, and esm', () => {
    expect(
      custom({ 'my-lib': { ...LIB, singleton: false, esm: true, build: 'separate' } })['my-lib']
    ).toMatchObject({
      singleton: false,
      build: 'separate',
      packageInfo: { esm: true },
    });
  });

  it('is never looked up in node_modules', () => {
    const io = workspace().setFile(
      path.join(WS, 'node_modules/my-lib/package.json'),
      JSON.stringify({ version: '9.0.0' })
    );

    expect(resolve({ custom: { 'my-lib': LIB } }, io)['my-lib']).not.toHaveProperty('packageJson');
  });

  it('records prune: false only when it is set', () => {
    const result = custom({ kept: { ...LIB, prune: false }, pruned: { ...LIB, prune: true } });

    expect(result['kept']).toMatchObject({ prune: false });
    expect(result['pruned']).not.toHaveProperty('prune');
  });

  it.each(['entryPoint', 'version'])('throws without %s', field => {
    const { [field as keyof typeof LIB]: _left, ...entry } = LIB;

    expect(() => custom({ 'my-lib': entry })).toThrow(`shared.custom 'my-lib' needs ${field}.`);
  });

  it.each(['auto', '^1.4.0', 'latest'])(
    'throws for version %s, which is no exact version',
    version => {
      expect(() => custom({ 'my-lib': { ...LIB, version } })).toThrow(
        `shared.custom 'my-lib' sets version '${version}'; a custom entry needs an exact semver version`
      );
    }
  );

  it.each(['secondaries', 'packageJson', 'requiredVersion', 'includeSecondaries'])(
    'throws for %s, a field a custom entry does not take',
    field => {
      expect(() => custom({ 'my-lib': { ...LIB, [field]: {} } })).toThrow(
        `shared.custom 'my-lib' sets '${field}', which a custom entry does not take`
      );
    }
  );

  it.each([
    ['equal to', 'rxjs'],
    ['under', 'rxjs/extra'],
  ])('throws for a key %s a shared package', (_, key) => {
    const run = () =>
      resolve(fromPackageJson().custom({ [key]: LIB }), workspace({ rxjs: '^7.0.0' }));

    expect(run).toThrow(`shared.custom '${key}' is`);
    expect(run).toThrow("the shared package 'rxjs', so one specifier would be published twice.");
  });

  it('takes a name the calls removed, a runtime package included', () => {
    const result = resolve(
      fromPackageJson().skip(['rxjs']).custom({ rxjs: LIB, 'es-module-shims': LIB }),
      workspace({ rxjs: '^7.0.0', 'es-module-shims': '^2.0.0' })
    );

    expect(Object.keys(result).sort()).toEqual(['es-module-shims', 'rxjs']);
  });

  // The top-level skip drops a key of either kind, so it leaves no package to collide with.
  it('is checked after the top-level skip', () => {
    const io = workspace({ rxjs: '^7.0.0' });
    const run = () =>
      resolveSharedConfig(
        { io, repo: createPackageJsonRepository(io) },
        withNativeFederation({ shared: fromPackageJson().custom({ rxjs: LIB }), skip: ['rxjs'] }),
        WS
      ).shared;

    expect(run).not.toThrow();
  });
});

describe('.custom()', () => {
  it('merges its calls, the later winning per name', () => {
    const shared = fromPackageJson()
      .custom({ a: LIB, b: LIB })
      .custom({ b: { ...LIB, version: '2.0.0' } })
      .get();

    expect(shared.custom).toEqual({ a: LIB, b: { ...LIB, version: '2.0.0' } });
  });

  it('keeps two chains from one base apart', () => {
    const base = fromPackageJson();
    base.custom({ a: LIB });

    expect(base.get().custom).toEqual({});
  });

  it('declares the same as a hand-written shared.custom', () => {
    const io = workspace();

    expect(resolve(fromPackageJson().custom({ 'my-lib': LIB }), io)).toEqual(
      resolve({ custom: { 'my-lib': LIB } }, io)
    );
  });
});

describe('packageInfo', () => {
  it.each<[string, () => SharedDependenciesConfig]>([
    [
      'in an .override',
      () =>
        fromPackageJson()
          .override({ rxjs: { packageInfo: LIB } as never })
          .get(),
    ],
    [
      'in a .patch',
      () =>
        fromPackageJson()
          .patch(['rxjs'], { packageInfo: LIB } as never)
          .get(),
    ],
    ['in the base cfg', () => fromPackageJson({ packageInfo: LIB } as never).get()],
    ['in a hand-written key', () => ({ packages: { rxjs: { packageInfo: LIB } as never } })],
  ])('%s throws, naming custom and the guide', (_, shared) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const run = () => resolve(shared(), workspace({ rxjs: '^7.0.0' }));

    expect(run).toThrow('packageInfo was removed in v5.');
    expect(run).toThrow(".custom({ 'name': { entryPoint, version } })");
    expect(run).toThrow(`${MIGRATION_GUIDE}#package-info`);
  });
});
