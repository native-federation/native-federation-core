import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { readShared, resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { logger } from '../utils/logger.js';
import { flattened } from './__test-helpers__/shared-packages.js';
import { helpersFor, type ConfigHelpers } from './__test-helpers__/config-helpers.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type { FederationConfig } from '../domain/config/federation-config.contract.js';

afterEach(() => vi.restoreAllMocks());

const WS = path.resolve('/ws');
const PLACED = path.join(WS, 'vendor/lib/package.json');

// The app declares and installs `a`; `lib` lives in vendor/lib, outside node_modules, with `./sub` exported.
function workspace(dependencies: Record<string, string> = { a: '^1.0.0' }): MemoryIo {
  return createMemoryIo()
    .setFile(path.join(WS, 'package.json'), JSON.stringify({ dependencies }))
    .setFile(path.join(WS, 'node_modules/a/package.json'), JSON.stringify({ version: '1.0.0' }))
    .setFile(
      PLACED,
      JSON.stringify({
        name: 'lib',
        version: '2.3.4',
        type: 'module',
        exports: { '.': './index.js', './sub': './sub.js' },
      })
    );
}

const resolve = async (
  shared: FederationConfig['shared'] | ((h: ConfigHelpers) => FederationConfig['shared']),
  io = workspace()
) => {
  const declared = withNativeFederation({
    name: 'mfe1',
    shared: typeof shared === 'function' ? shared(helpersFor(io)) : shared,
  });
  return flattened(
    resolveSharedConfig(
      { io, repo: createPackageJsonRepository(io) },
      { ...declared, shared: await readShared(declared.shared, { workspaceRoot: WS }) },
      WS,
      []
    ),
    createPackageJsonRepository(io)
  );
};

const placing = (h: ConfigHelpers) =>
  h.fromPackageJson('package.json').override({ lib: { packageJson: 'vendor/lib/package.json' } });

describe('a package placed with packageJson', () => {
  it('is shared from its own package.json, with its secondaries', async () => {
    const result = await resolve(placing);

    expect(Object.keys(result).sort()).toEqual(['a', 'lib', 'lib/sub']);
    expect(result['lib']).toMatchObject({ packageJson: PLACED, requiredVersion: '~2.3.0' });
    expect(result['lib/sub']).toMatchObject({ packageJson: PLACED });
  });

  it('needs no declaration, as an .override or a hand-written key', async () => {
    const placed = { packageJson: 'vendor/lib/package.json' };

    await expect(resolve(placing)).resolves.toBeDefined();
    expect((await resolve({ packages: { lib: placed } }))['lib']).toMatchObject({
      packageJson: PLACED,
    });
  });

  // A hand-written key takes the one version path, so it publishes its own version floored.
  it('as a hand-written key, publishes its own version floored to ~, without a warning', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = await resolve({
      packages: { lib: { packageJson: 'vendor/lib/package.json' } },
    });

    expect(result['lib']).toMatchObject({ packageJson: PLACED, requiredVersion: '~2.3.0' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('can be named by a later .patch() and .only()', async () => {
    const result = await resolve(h =>
      h
        .fromPackageJson('package.json')
        .override({ '@org/a': { packageJson: 'vendor/lib/package.json' } })
        .patch(['@org'], { build: 'pool', pool: 'org' })
        .only(['@org/a'])
    );

    expect(Object.keys(result)).toEqual(['@org/a', '@org/a/sub']);
    expect(result['@org/a']).toMatchObject({ build: 'pool', pool: 'org', packageJson: PLACED });
  });

  // The placed file is the package's one package.json: a protocol range reads its version, not
  // the copy node_modules holds.
  it.each(['workspace:*', 'catalog:'])(
    'reads the version of a declared %s package from its placed package.json',
    async declaredAs => {
      const io = workspace({ lib: declaredAs }).setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '2.0.0' })
      );

      const result = await resolve(placing, io);

      expect(result['lib']).toMatchObject({ requiredVersion: '~2.3.0', packageJson: PLACED });
    }
  );

  it('keeps the declared range of a declared package', async () => {
    const result = await resolve(placing, workspace({ lib: '^2.0.0' }));

    expect(result['lib']).toMatchObject({ requiredVersion: '^2.0.0', packageJson: PLACED });
  });

  // The docs state the default, so nothing warns.
  it('takes its own version floored to ~ when nothing declares it, without a warning', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = await resolve(placing);

    expect(result['lib']!.requiredVersion).toBe('~2.3.0');
    expect(warn).not.toHaveBeenCalled();
  });

  // `{ range }` applies to its own version, 2.3.4, floored.
  it.each([
    ['requiredVersion', { requiredVersion: '^2.0.0' }, '2.3.4', '^2.0.0'],
    ['requiredVersion.range', { requiredVersion: { range: '^' as const } }, '2.3.4', '^2.0.0'],
    [
      'requiredVersion.version',
      { requiredVersion: { version: '2.0.0', range: 'exact' as const } },
      '2.0.0',
      '2.0.0',
    ],
  ])('publishes what %s sets', async (_, cfg, version, requiredVersion) => {
    const result = await resolve(h =>
      h
        .fromPackageJson('package.json')
        .override({ lib: { packageJson: 'vendor/lib/package.json', ...cfg } })
    );

    expect(result['lib']).toMatchObject({ version, requiredVersion });
  });

  it('throws for a version beside packageJson, naming requiredVersion', async () => {
    await expect(
      resolve(h =>
        h.fromPackageJson('package.json').override({
          lib: { packageJson: 'vendor/lib/package.json', version: '2.0.0' } as never,
        })
      )
    ).rejects.toThrow(
      'version on a shared or mapping package was removed in v5. Use requiredVersion'
    );
  });

  // Each .override starts the package over, so the last one decides where it is.
  describe('and then overridden again', () => {
    const placed = { packageJson: 'vendor/lib/package.json' };

    it('is unplaced by a later .override, so one that is not installed throws', async () => {
      await expect(
        resolve(h =>
          h
            .fromPackageJson('package.json')
            .override({ lib: placed })
            .override({ lib: { singleton: false } })
        )
      ).rejects.toThrow("Could not resolve 'lib'");
    });

    it('is shared from node_modules when declared and installed', async () => {
      const io = workspace({ lib: '^2.0.0' }).setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '2.0.0' })
      );

      const result = await resolve(
        h =>
          h
            .fromPackageJson('package.json')
            .override({ lib: placed })
            .override({ lib: { singleton: false } }),
        io
      );

      expect(result['lib']).toMatchObject({
        singleton: false,
        packageJson: path.join(WS, 'node_modules/lib/package.json'),
      });
    });

    it('keeps the placement the later .override sets', async () => {
      const result = await resolve(
        h =>
          h
            .fromPackageJson('package.json')
            .override({ lib: { singleton: false } })
            .override({ lib: placed }),
        workspace({ lib: '^2.0.0' })
      );

      expect(result['lib']).toMatchObject({ packageJson: PLACED });
    });
  });

  it('throws when its package.json is not a file, naming the path', async () => {
    await expect(
      resolve(h =>
        h
          .fromPackageJson('package.json')
          .override({ lib: { packageJson: 'vendor/gone/package.json' } })
      )
    ).rejects.toThrow(
      `Shared package 'lib' sets packageJson 'vendor/gone/package.json', and ` +
        `${path.join(WS, 'vendor/gone/package.json')} is not a file.`
    );
  });

  describe('whose package.json has no version', () => {
    const io = () =>
      workspace().setFile(PLACED, JSON.stringify({ name: 'lib', exports: { '.': './index.js' } }));

    it('throws without a version to take, naming the override', async () => {
      await expect(resolve(placing, io())).rejects.toThrow(
        `Shared package 'lib' resolves to ${PLACED}, which has no exact version. Add one, or set ` +
          'requiredVersion: { version }.'
      );
    });

    // 4.x passed normalize with a version here, then dropped the record, which read none.
    it('takes the version requiredVersion: { version } overrides it with', async () => {
      const result = await resolve(
        h =>
          h.fromPackageJson('package.json').override({
            lib: { packageJson: 'vendor/lib/package.json', requiredVersion: { version: '1.0.0' } },
          }),
        io()
      );

      expect(result['lib']).toMatchObject({
        version: '1.0.0',
        requiredVersion: '~1.0.0',
        packageJson: PLACED,
      });
    });
  });

  it.each([
    [
      '.patch()',
      (h: ConfigHelpers) =>
        h
          .fromPackageJson('package.json')
          .patch(['a'], { packageJson: 'vendor/lib/package.json' } as never),
    ],
    [
      'The fromPackageJson() cfg',
      (h: ConfigHelpers) =>
        h.fromPackageJson('package.json', { packageJson: 'vendor/lib/package.json' } as never),
    ],
  ])('throws in %s, which can name many packages', async (where, shared) => {
    await expect(resolve(shared)).rejects.toThrow(
      `${where} sets packageJson, which places one package: set it in ` +
        '.override({ name: { packageJson } }) or on a shared.packages key.'
    );
  });
});
