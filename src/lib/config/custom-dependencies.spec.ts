import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { helpersFor, type ConfigHelpers } from './__test-helpers__/config-helpers.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { logger } from '../utils/logger.js';
import { flattened } from './__test-helpers__/shared-packages.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type {
  CustomDependencyConfig,
  SharedDependenciesConfig,
} from '../domain/config/dependency-config.contract.js';
import type { PackageJsonDependenciesBuilder } from '../domain/config/config-builders.contract.js';

afterEach(() => vi.restoreAllMocks());

const WS = path.resolve('/ws');
const LIB = { entryPoint: 'vendor/my-lib/index.js', version: '1.4.2' };

// Each dependency is installed at 1.0.0.
const workspace = (dependencies: Record<string, string> = {}): MemoryIo => {
  const io = createMemoryIo().setFile(
    path.join(WS, 'package.json'),
    JSON.stringify({ dependencies })
  );
  for (const name of Object.keys(dependencies)) {
    io.setFile(path.join(WS, 'node_modules', name, 'package.json'), '{"version":"1.0.0"}');
  }
  return io;
};

const resolve = (shared: SharedDependenciesConfig, io = workspace()) =>
  flattened(
    resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      { ...withNativeFederation({ name: 'mfe1', shared }), shared },
      WS,
      []
    ),
    createPackageJsonRepository(io)
  );

const resolveBuilt = async (
  chain: (h: ConfigHelpers) => PackageJsonDependenciesBuilder,
  io = workspace()
) => resolve(await chain(helpersFor(io)).get({ workspaceRoot: WS }), io);

const custom = (entries: Record<string, unknown>) =>
  resolve({ custom: entries as Record<string, CustomDependencyConfig> });

describe('a custom entry', () => {
  it('publishes its file under its key, starting from the defaults table', () => {
    expect(custom({ 'my-lib': LIB })['my-lib']).toEqual({
      singleton: true,
      strictVersion: true,
      requiredVersion: '~1.4.0',
      version: '1.4.2',
      custom: { file: path.join(WS, 'vendor/my-lib/index.js'), esm: false },
      build: 'package',
    });
  });

  it('takes the config fields of a package, and esm', () => {
    const fields = {
      singleton: false,
      strictVersion: false,
      build: 'pool',
      pool: 'p',
      chunks: false,
      shareScope: 'x',
      preload: true,
    };

    expect(custom({ 'my-lib': { ...LIB, ...fields, esm: true } })['my-lib']).toMatchObject({
      ...fields,
      custom: { esm: true },
    });
  });

  it("throws on build: 'separate'", () => {
    expect(() => custom({ 'my-lib': { ...LIB, build: 'separate' } })).toThrow(
      "Shared package 'my-lib' sets build: 'separate'"
    );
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
        `shared.custom 'my-lib' sets version "${version}", which is not an exact version. A ` +
          "custom entry needs one, such as '1.4.2'."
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

  it('throws for platform, which only the top-level config sets', () => {
    expect(() => custom({ 'my-lib': { ...LIB, platform: 'node' } })).toThrow(
      'platform on a shared package was removed in v5. Use the top-level platform, ' +
        `withNativeFederation({ platform }). See ${MIGRATION_GUIDE}#platform.`
    );
  });

  it.each([
    ['equal to', 'rxjs'],
    ['under', 'rxjs/extra'],
  ])('throws for a key %s a shared package', async (_, key) => {
    const run = resolveBuilt(
      h => h.fromPackageJson('package.json').custom({ [key]: LIB }),
      workspace({ rxjs: '^1.0.0' })
    );

    await expect(run).rejects.toThrow(
      `shared.custom '${key}' is ${key === 'rxjs' ? '' : 'under '}the shared package 'rxjs', so ` +
        'one specifier would be published twice.'
    );
  });

  it('takes a name the calls removed, a runtime package included', async () => {
    const result = await resolveBuilt(
      h =>
        h
          .fromPackageJson('package.json')
          .skip(['rxjs'])
          .custom({ rxjs: LIB, 'es-module-shims': LIB }),
      workspace({ rxjs: '^7.0.0', 'es-module-shims': '^2.0.0' })
    );

    expect(Object.keys(result).sort()).toEqual(['es-module-shims', 'rxjs']);
  });
});

describe('.custom()', () => {
  it('keeps two chains from one base apart', async () => {
    const base = helpersFor(workspace()).fromPackageJson('package.json');
    base.custom({ a: LIB });

    expect((await base.get({ workspaceRoot: WS })).custom).toEqual({});
  });

  it('declares the same as a hand-written shared.custom', async () => {
    const io = workspace();

    expect(
      await resolveBuilt(h => h.fromPackageJson('package.json').custom({ 'my-lib': LIB }), io)
    ).toEqual(resolve({ custom: { 'my-lib': LIB } }, io));
  });
});

describe('packageInfo', () => {
  it.each<
    [string, (h: ConfigHelpers) => PackageJsonDependenciesBuilder | SharedDependenciesConfig]
  >([
    [
      'in an .override',
      h => h.fromPackageJson('package.json').override({ rxjs: { packageInfo: LIB } as never }),
    ],
    [
      'in a .patch',
      h => h.fromPackageJson('package.json').patch(['rxjs'], { packageInfo: LIB } as never),
    ],
    ['in the base cfg', h => h.fromPackageJson('package.json', { packageInfo: LIB } as never)],
    ['in a hand-written key', () => ({ packages: { rxjs: { packageInfo: LIB } as never } })],
  ])('%s throws, naming custom and the guide', async (_, shared) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = workspace({ rxjs: '^7.0.0' });
    const run = async () => {
      const value = shared(helpersFor(io));
      return resolve('get' in value ? await value.get({ workspaceRoot: WS }) : value, io);
    };

    await expect(run()).rejects.toThrow(
      "packageInfo was removed in v5. Use a custom entry, fromPackageJson('package.json', " +
        `cfg).custom({ 'name': { entryPoint, version } }). See ${MIGRATION_GUIDE}#package-info.`
    );
  });
});
