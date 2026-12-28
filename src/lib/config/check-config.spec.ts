import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { withNativeFederation } from './with-native-federation.js';
import { mappingPackagesOf, readMappings } from './resolve-mappings.js';
import { readShared, resolveSharedConfig } from './resolve-shared.js';
import { MIGRATION_GUIDE } from './migration-guide.js';
import { contextFor, helpersFor, type ConfigHelpers } from './__test-helpers__/config-helpers.js';
import { typescriptFactories } from '../typescript/__test-helpers__/typescript-providers.js';
import { logger } from '../utils/logger.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import type {
  FederationConfig,
  MappingPackageConfig,
} from '../domain/config/federation-config.contract.js';
import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';

const WS = path.resolve('/ws');

const declare = (config: object) => withNativeFederation(config as FederationConfig);

const messageOf = async (run: () => unknown): Promise<string> => {
  try {
    await run();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
};

const FEATURES = 'The options are integrityHashes, strictImports, importGraph.';
const SHARED =
  'The options are singleton, strictVersion, requiredVersion, secondaries, build, pool, chunks, ' +
  'shareScope, preload, packageJson.';
const MAPPING =
  'The options are singleton, strictVersion, requiredVersion, secondaries, build, pool, chunks, ' +
  'shareScope, preload, version, entries.';

// Four installed packages; `c` has a folder with its own name.
const NAMES = ['rxjs', 'c', 'd', 'e'];
const EXPORTS: Record<string, Record<string, string>> = {
  rxjs: { '.': './index.js', './ajax': './ajax.js' },
  c: { '.': './index.js', './c/sub': './c/sub.js' },
};

const workspace = () => {
  const io = createMemoryIo()
    .setFile(
      path.join(WS, 'package.json'),
      JSON.stringify({ dependencies: Object.fromEntries(NAMES.map(name => [name, '^1.0.0'])) })
    )
    .setFile(
      path.join(WS, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { paths: { '@org/ui': ['./libs/ui/index.ts'] } } })
    );
  for (const name of NAMES) {
    const folder = path.join(WS, 'node_modules', name);
    const exports = EXPORTS[name] ?? { '.': './index.js' };
    io.setFile(path.join(folder, 'package.json'), JSON.stringify({ version: '1.0.0', exports }));
    for (const file of Object.values(exports)) io.setFile(path.join(folder, file), '');
  }
  return io;
};

const readSharedOf = async (shared: (h: ConfigHelpers) => FederationConfig['shared']) => {
  const io = workspace();
  return resolveSharedConfig(
    { io, repo: createPackageJsonRepository(io) },
    {
      platform: 'browser',
      shared: await readShared(shared(helpersFor(io)), { workspaceRoot: WS }),
    },
    WS,
    []
  );
};

const readMappingsOf = async (
  mappings: (h: ConfigHelpers) => FederationConfig['sharedMappings']
) => {
  const io = workspace();
  const { navigator } = typescriptFactories(io);
  const read = await readMappings(mappings(helpersFor(io)), contextFor(WS, navigator));
  return mappingPackagesOf(read);
};

const singelton = { singelton: true } as DependencyConfig;

describe('unknown options in withNativeFederation', () => {
  it.each([
    [
      'at the top',
      { exposed: {} },
      "Unknown option 'exposed' in 'withNativeFederation()'. The options are name, version, " +
        'exposes, shared, platform, sharedMappings, chunkFiles, externals, shareScope, features.',
    ],
    [
      'in features',
      { features: { strictImport: false } },
      `Unknown option 'strictImport' in 'features'. ${FEATURES}`,
    ],
    [
      'in chunkFiles',
      { chunkFiles: { prefx: 'a-' } },
      "Unknown option 'prefx' in 'chunkFiles'. The options are prefix, relative.",
    ],
    [
      'in exposes entries',
      { exposes: { './a': { file: 'a.ts', elemnt: 'a' }, './b': 'b.ts', './c': { elemnt: 'c' } } },
      "Unknown option 'elemnt' in './a', './c'. The options are file, element.",
    ],
  ])('throws %s', async (_, config, message) => {
    expect(await messageOf(() => declare(config))).toBe(message);
  });

  it('lists the mistakes of every level in one error', async () => {
    const config = { skipp: [], features: { strictImport: false }, externals: 'react' };

    const lines = (await messageOf(() => declare(config))).split('\n');

    expect(lines).toEqual([
      expect.stringContaining("Unknown option 'skipp' in 'withNativeFederation()'."),
      `Unknown option 'strictImport' in 'features'. ${FEATURES}`,
      "externals takes an array of names, such as ['react'].",
    ]);
  });

  it('checks a class instance too', () => {
    class Config {
      name = 'a';
      skip = ['rxjs'];
    }

    expect(() => declare(new Config())).toThrow('Top-level skip was removed in v5.');
  });

  it('throws for features written as a list', () => {
    expect(() => declare({ features: ['strictImports'] })).toThrow(
      "Unknown option '0' in 'features'."
    );
  });

  it('names every removed option first, each once', async () => {
    const config = { exposed: {}, skip: [], features: { ignoreUnusedDeps: true } };

    const lines = (await messageOf(() => declare(config))).split('\n');

    expect(lines).toEqual([
      expect.stringContaining(`${MIGRATION_GUIDE}#skip-list`),
      expect.stringContaining(`${MIGRATION_GUIDE}#ignore-unused-deps`),
      expect.stringContaining("Unknown option 'exposed'"),
    ]);
  });

  it.each([
    ['options set to undefined', { skip: undefined, exposed: undefined }],
    ['a declared config', declare({ name: 'a', exposes: { './a': 'a.ts' } })],
    ['fields without a value', { exposes: null, features: null, externals: null }],
  ])('accepts %s in silence', (_, config) => {
    const warn = vi.spyOn(logger, 'warn');

    expect(() => declare(config)).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('unknown options on a package', () => {
  it('throws for one in .patch', async () => {
    const shared = (h: ConfigHelpers) => h.fromPackageJson('package.json').patch(['c'], singelton);

    expect(await messageOf(() => readSharedOf(shared))).toBe(
      `Unknown option 'singelton' in 'c'. ${SHARED}`
    );
  });

  it('names a typo in the base cfg once, with three packages', async () => {
    const shared = (h: ConfigHelpers) => h.fromPackageJson('package.json', singelton);

    expect(await messageOf(() => readSharedOf(shared))).toBe(
      `Unknown option 'singelton' in 'rxjs', 'c', 'd' and 1 more. ${SHARED}`
    );
  });

  it('names a removed field before a typo', async () => {
    const packages = { c: { ...singelton, includeSecondaries: true } as DependencyConfig };

    expect(await messageOf(() => readSharedOf(() => ({ packages })))).toContain(
      'includeSecondaries was removed in v5.'
    );
  });

  it('throws for one on a mapping package', async () => {
    const cfg = singelton as Omit<MappingPackageConfig, 'entries'>;

    expect(await messageOf(() => readMappingsOf(h => h.fromTsConfig('tsconfig.json', cfg)))).toBe(
      `Unknown option 'singelton' in '@org/ui'. ${MAPPING}`
    );
  });
});

describe('a full name in secondaries.exclude', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const warningsFor = async (exclude: string[]) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await readSharedOf(h => h.fromPackageJson('package.json', { secondaries: { exclude } }));
    return warn.mock.calls.map(([message]) => message);
  };

  it('warns for its own package only', async () => {
    expect(await warningsFor(['rxjs/ajax'])).toEqual([
      "secondaries.exclude of 'rxjs' has 'rxjs/ajax'. Paths are relative to the package: 'ajax', not 'rxjs/ajax'.",
    ]);
  });

  it.each([
    ['a relative path', ['ajax']],
    ['a path no package has', ['testing']],
    ['a path under a folder with the name of the package', ['c/sub']],
    ['a pattern', ['rxjs/*']],
  ])('is silent for %s', async (_, exclude) => {
    expect(await warningsFor(exclude)).toEqual([]);
  });
});
