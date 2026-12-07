import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { resolveSharedConfig } from './resolve-shared.js';
import { withNativeFederation } from './with-native-federation.js';
import { fromPackageJson } from './from-package-json.js';
import { logger } from '../utils/logger.js';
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

const resolve = (shared: FederationConfig['shared'], io = workspace()) =>
  resolveSharedConfig(
    { io, repo: createPackageJsonRepository(io) },
    withNativeFederation({ shared }),
    WS
  ).shared;

describe('a package placed with packageJson', () => {
  it('is shared from its own package.json, with its secondaries', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = resolve(
      fromPackageJson().override({ lib: { packageJson: 'vendor/lib/package.json' } })
    );

    expect(Object.keys(result).sort()).toEqual(['a', 'lib', 'lib/sub']);
    expect(result['lib']).toMatchObject({ packageJson: PLACED, requiredVersion: '~2.3.0' });
    expect(result['lib/sub']).toMatchObject({ packageJson: PLACED });
  });

  it('needs no declaration, as an .override or a hand-written key', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const placed = { packageJson: 'vendor/lib/package.json' };

    expect(() => resolve(fromPackageJson().override({ lib: placed }))).not.toThrow();
    expect(resolve({ packages: { lib: placed } })['lib']).toMatchObject({ packageJson: PLACED });
  });

  // A hand-written key is shared as written (D26, D24) until sharing/05 and (b), so it does not
  // claim a range taken from its own version.
  it('as a hand-written key, publishes requiredVersion as written and does not warn', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = resolve({ packages: { lib: { packageJson: 'vendor/lib/package.json' } } });

    expect(result['lib']).toMatchObject({ packageJson: PLACED, requiredVersion: 'auto' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('can be named by a later .patch() and .only()', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = resolve(
      fromPackageJson()
        .override({ '@org/a': { packageJson: 'vendor/lib/package.json' } })
        .patch(['@org/*'], { build: 'pool', pool: 'org' })
        .only(['@org/a'])
    );

    expect(Object.keys(result)).toEqual(['@org/a', '@org/a/sub']);
    expect(result['@org/a']).toMatchObject({ build: 'pool', pool: 'org', packageJson: PLACED });
  });

  // The placed file is the package's one package.json: a protocol range reads its version, not
  // the copy node_modules holds.
  it.each(['workspace:*', 'catalog:'])(
    'reads the version of a declared %s package from its placed package.json',
    declaredAs => {
      const io = workspace({ lib: declaredAs }).setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '2.0.0' })
      );

      const result = resolve(
        fromPackageJson().override({ lib: { packageJson: 'vendor/lib/package.json' } }),
        io
      );

      expect(result['lib']).toMatchObject({ requiredVersion: '~2.3.0', packageJson: PLACED });
    }
  );

  it('keeps the declared range of a declared package', () => {
    const result = resolve(
      fromPackageJson().override({ lib: { packageJson: 'vendor/lib/package.json' } }),
      workspace({ lib: '^2.0.0' })
    );

    expect(result['lib']).toMatchObject({ requiredVersion: '^2.0.0', packageJson: PLACED });
  });

  it('warns once that no range is set when no dependencies list declares it', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    resolve(
      fromPackageJson().override({
        lib: { packageJson: 'vendor/lib/package.json' },
        'lib/sub': { packageJson: 'vendor/lib/package.json' },
      })
    );

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "Shared package 'lib' is placed with packageJson and no dependencies list declares it, so " +
        'its required version is taken from its own version. Set requiredVersion to choose the ' +
        'range.'
    );
  });

  // `{ range }` applies to the version itself, as it does to a protocol value's installed one.
  it.each([
    ['version', { version: '2.0.0' }, '2.0.0'],
    ['requiredVersion', { requiredVersion: '^2.0.0' }, '^2.0.0'],
    ['requiredVersion.range', { requiredVersion: { range: '^' as const } }, '^2.3.4'],
  ])('does not warn when %s is set', (_, cfg, requiredVersion) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const result = resolve(
      fromPackageJson().override({ lib: { packageJson: 'vendor/lib/package.json', ...cfg } })
    );

    expect(warn).not.toHaveBeenCalled();
    expect(result['lib']!.requiredVersion).toBe(requiredVersion);
  });

  // The calls reduce to one result, and placement is read from it, not from the calls.
  describe('and then overridden again', () => {
    const placed = { packageJson: 'vendor/lib/package.json' };

    it('is unplaced by a later .override, so an undeclared name fails the name check', () => {
      expect(() =>
        resolve(
          fromPackageJson()
            .override({ lib: placed })
            .override({ lib: { singleton: false } })
        )
      ).toThrow(".override() names 'lib', which the dependencies of");
    });

    it('is shared from node_modules when declared and installed', () => {
      const io = workspace({ lib: '^2.0.0' }).setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '2.0.0' })
      );

      const result = resolve(
        fromPackageJson()
          .override({ lib: placed })
          .override({ lib: { singleton: false } }),
        io
      );

      expect(result['lib']).toMatchObject({
        singleton: false,
        packageJson: path.join(WS, 'node_modules/lib/package.json'),
      });
    });

    it('keeps the placement the later .override sets', () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const result = resolve(
        fromPackageJson()
          .override({ lib: { singleton: false } })
          .override({ lib: placed })
      );

      expect(result['lib']).toMatchObject({ packageJson: PLACED });
    });
  });

  it('throws for two keys of one package placed at different files, naming both', () => {
    const other = path.join(WS, 'vendor/lib2/package.json');
    const io = workspace().setFile(other, JSON.stringify({ name: 'lib', version: '2.3.4' }));

    expect(() =>
      resolve(
        fromPackageJson().override({
          lib: { packageJson: 'vendor/lib/package.json' },
          'lib/sub': { packageJson: 'vendor/lib2/package.json' },
        }),
        io
      )
    ).toThrow(`Shared package 'lib' is placed at ${PLACED} and, through 'lib/sub', at ${other}.`);
  });

  it('throws when its package.json is not a file, naming the path', () => {
    expect(() =>
      resolve(fromPackageJson().override({ lib: { packageJson: 'vendor/gone/package.json' } }))
    ).toThrow(
      `Shared package 'lib' sets packageJson 'vendor/gone/package.json', and ` +
        `${path.join(WS, 'vendor/gone/package.json')} is not a file.`
    );
  });

  describe('whose package.json has no version', () => {
    const io = () =>
      workspace().setFile(PLACED, JSON.stringify({ name: 'lib', exports: { '.': './index.js' } }));

    it('throws when no dependencies list declares it', () => {
      expect(() =>
        resolve(
          fromPackageJson().override({ lib: { packageJson: 'vendor/lib/package.json' } }),
          io()
        )
      ).toThrow(
        `Shared package 'lib' is placed at ${PLACED}, which has no version, and no dependencies ` +
          'list declares it. Set its version.'
      );
    });

    it('takes the version it is given', () => {
      const result = resolve(
        fromPackageJson().override({
          lib: { packageJson: 'vendor/lib/package.json', version: '1.0.0' },
        }),
        io()
      );

      expect(result['lib']).toMatchObject({ requiredVersion: '1.0.0', packageJson: PLACED });
    });
  });

  it.each([
    [
      '.patch()',
      () => fromPackageJson().patch(['a'], { packageJson: 'vendor/lib/package.json' } as never),
    ],
    [
      'The fromPackageJson() cfg',
      () => fromPackageJson({ packageJson: 'vendor/lib/package.json' } as never),
    ],
  ])('throws in %s, which can name many packages', (where, shared) => {
    expect(() => resolve(shared())).toThrow(
      `${where} sets packageJson, which places one package: set it in ` +
        '.override({ name: { packageJson } }) or on a shared.packages key.'
    );
  });
});
