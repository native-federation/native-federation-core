import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { mapAliases } from './mapped-paths.js';
import { declareSharedMappings } from './declared-mappings.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { AliasMap } from '../domain/core/providers.contract.js';
import type {
  NormalizedFederationConfig,
  SharedMappingConfigs,
  SharedMappingEntry,
} from '../domain/config/federation-config.contract.js';
import {
  mappingsFromWorkspace,
  normalizeMappingConfig,
  resolveMappingConfig,
} from './mapping-utils.js';

const ROOT = path.resolve('/ws');
const TSCONFIG = path.join(ROOT, 'tsconfig.json');

// The tsconfig's `paths` as an AliasMap, targets joined onto its folder; reading a real tsconfig is
// the navigator's (src/lib/typescript/tsconfig.spec.ts).
function aliasesOf(io: FileReaderPort, tsConfig: string): AliasMap {
  const paths: Record<string, string[]> =
    JSON.parse(io.readText(tsConfig)).compilerOptions.paths ?? {};
  return Object.fromEntries(
    Object.entries(paths).map(([key, targets]) => [
      key,
      targets.map(t => path.join(path.dirname(tsConfig), t)),
    ])
  );
}

// Select as normalize does, without its warnings and the skip list.
function readMappings(io: FileReaderPort, tsConfig: string, entries?: SharedMappingEntry[]) {
  const { selection, configs, packages } = declareSharedMappings(entries);
  const aliases = aliasesOf(io, tsConfig);
  const paths = mapAliases(io, aliases, selection.patterns);
  return { paths, keys: Object.keys(aliases), configs, packages };
}

const writeTsConfig = (paths: Record<string, string[]> | undefined) =>
  createMemoryIo().setFile(
    TSCONFIG,
    JSON.stringify(paths ? { compilerOptions: { paths } } : { compilerOptions: {} })
  );

describe('mapAliases', () => {
  it('shares all mappings when none are explicitly configured', () => {
    const io = writeTsConfig({ '@a': ['a/index.ts'], '@b': ['b/index.ts'] });
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(Object.keys(result).sort()).toEqual(['@a', '@b']);
  });

  it('shares only the configured subset when provided', () => {
    const io = writeTsConfig({ '@a': ['a/index.ts'], '@b': ['b/index.ts'] });
    const { paths: result } = readMappings(io, TSCONFIG, ['@a']);
    expect(Object.keys(result)).toEqual(['@a']);
  });

  // A declaration names a package; it selects nothing, so `@b` stays unshared.
  it('collects { package } entries with their config, without selecting them', () => {
    const io = writeTsConfig({ '@a/x': ['a/x.ts'], '@b': ['b/index.ts'] });
    const result = readMappings(io, TSCONFIG, [{ package: '@a/x', singleton: false }, '@a/x']);
    expect(result.packages).toEqual({ '@a/x': { singleton: false } });
    expect(Object.keys(result.paths)).toEqual(['@a/x']);
    expect(result.configs).toEqual({});
  });

  // Only an absent sharedMappings shares everything; declarations never count as a selection.
  it.each([
    ['only declarations', [{ package: '@a/x' }]],
    ['an empty list', []],
  ])('selects nothing from %s', (_label, entries) => {
    const io = writeTsConfig({ '@a/x': ['a/x.ts'], '@b': ['b/index.ts'] });
    expect(readMappings(io, TSCONFIG, entries).paths).toEqual({});
  });

  // Builder output through selection and lookup: the package config reaches every entry point,
  // while a sibling that only shares the prefix's characters keeps its own.
  it('resolves every import under a declared package to its config', () => {
    const io = writeTsConfig({
      '@org/lib': ['libs/lib/index.ts'],
      '@org/lib/testing': ['libs/lib/testing/index.ts'],
      '@org/library': ['libs/library/index.ts'],
    });
    const entries = mappingsFromWorkspace({ singleton: true })
      .patch(['@org/library'], { pool: 'patch' })
      .package('@org/lib', { pool: 'lib' })
      .get();

    const { paths, configs, packages } = readMappings(io, TSCONFIG, entries);
    const normalized = (c: SharedMappingConfigs) =>
      Object.fromEntries(Object.entries(c).map(([k, v]) => [k, normalizeMappingConfig(v, true)]));
    const pool = (importName: string) =>
      resolveMappingConfig(importName, {
        sharedMappingsConfig: normalized(configs),
        sharedMappingPackages: normalized(packages),
        features: { mappingVersion: true } as NormalizedFederationConfig['features'],
      }).pool;

    expect(Object.keys(paths).sort()).toEqual(['@org/lib', '@org/lib/testing', '@org/library']);
    expect(['@org/lib', '@org/lib/testing', '@org/library'].map(pool)).toEqual([
      'lib',
      'lib',
      'patch',
    ]);
  });

  it('selects every key matching a wildcard pattern', () => {
    const io = writeTsConfig({
      '@org/ui': ['libs/ui/index.ts'],
      '@org/auth': ['libs/auth/index.ts'],
      '@other/x': ['libs/x/index.ts'],
    });
    const { paths: result } = readMappings(io, TSCONFIG, ['@org/*']);
    expect(Object.keys(result).sort()).toEqual(['@org/auth', '@org/ui']);
  });

  // A tsconfig key may itself contain the wildcard; the pattern has to match it verbatim too.
  it('selects a wildcard tsconfig key', () => {
    const io = writeTsConfig({
      '@org/ui/*': ['libs/ui/*/index.ts'],
      '@org/auth': ['libs/auth/index.ts'],
    });
    const { paths: result } = readMappings(io, TSCONFIG, ['@org/ui/*']);
    expect(Object.keys(result)).toEqual(['@org/ui/*']);
  });

  it('does not let an exact pattern match a wildcard key', () => {
    const io = writeTsConfig({ '@org/ui/*': ['libs/ui/*/index.ts'] });
    const { paths: result } = readMappings(io, TSCONFIG, ['@org/ui']);
    expect(result).toEqual({});
  });

  it('accepts a mix of plain keys and annotated tuples', () => {
    const io = writeTsConfig({
      '@org/a': ['libs/a/index.ts'],
      '@org/b': ['libs/b/index.ts'],
      '@org/c': ['libs/c/index.ts'],
    });
    const result = readMappings(io, TSCONFIG, ['@org/a', [['@org/b'], { singleton: false }]]);

    expect(Object.keys(result.paths).sort()).toEqual(['@org/a', '@org/b']);
    expect(result.configs).toEqual({ '@org/b': { singleton: false } });
  });

  it('uses the first path entry of each mapping', () => {
    const io = writeTsConfig({ '@a': ['a/first.ts', 'a/second.ts'] });
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(result).toEqual({ '@a': path.join(ROOT, 'a/first.ts') });
  });

  // D40: TypeScript tries the targets in order and takes the first that exists.
  it('takes the first target of a key that exists', () => {
    const io = writeTsConfig({ '@a': ['a/missing.ts', 'a/second.ts'] }).setFile(
      path.join(ROOT, 'a/second.ts'),
      ''
    );
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(result).toEqual({ '@a': path.join(ROOT, 'a/second.ts') });
  });

  // TypeScript reads a folder's package.json when it has no index file, so the folder exists.
  it('takes a folder target with a package.json and no index file', () => {
    const io = writeTsConfig({ '@a': ['libs/pkg', 'libs/later.ts'] })
      .setFile(path.join(ROOT, 'libs/pkg/package.json'), '{"types": "src/main.d.ts"}')
      .setFile(path.join(ROOT, 'libs/later.ts'), '');
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(result).toEqual({ '@a': path.join(ROOT, 'libs/pkg') });
  });

  it('skips a folder target with neither an index file nor a package.json', () => {
    const io = writeTsConfig({ '@a': ['libs/empty', 'libs/later.ts'] })
      .setFile(path.join(ROOT, 'libs/empty/README.md'), '')
      .setFile(path.join(ROOT, 'libs/later.ts'), '');
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(result).toEqual({ '@a': path.join(ROOT, 'libs/later.ts') });
  });

  // Limit (shared-mappings.md): TypeScript would take 'libs/types' through its .d.ts, but a
  // declaration cannot be bundled, so the next target is read.
  it('skips an extensionless target that exists only as a declaration file', () => {
    const io = writeTsConfig({ '@a': ['libs/types', 'libs/later.ts'] })
      .setFile(path.join(ROOT, 'libs/types.d.ts'), '')
      .setFile(path.join(ROOT, 'libs/later.ts'), '');
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(result).toEqual({ '@a': path.join(ROOT, 'libs/later.ts') });
  });

  // Limit (shared-mappings.md): TypeScript would try 'b/*' per specifier; core reads one target.
  it('reads only the first target of a wildcard key', () => {
    const io = writeTsConfig({ '@w/*': ['a/*', 'b/*'] }).setFile(path.join(ROOT, 'b/x.ts'), '');
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(result).toEqual({ '@w/*': path.join(ROOT, 'a/*') });
  });

  // An extensionless target never matched the file the analysis reports, so the mapping was
  // pruned and inlined. A folder must stay a folder: everything under it belongs to the mapping.
  it('adds the extension to a target that names no file or folder, and leaves a folder alone', () => {
    const io = writeTsConfig({ '@p/noext': ['libs/noext/index'], '@p/dir': ['libs/dir'] })
      .setFile(path.join(ROOT, 'libs/noext/index.ts'), '')
      .setFile(path.join(ROOT, 'libs/dir/index.ts'), '');

    const { paths: result } = readMappings(io, TSCONFIG);

    expect(result).toEqual({
      '@p/noext': path.join(ROOT, 'libs/noext/index.ts'),
      '@p/dir': path.join(ROOT, 'libs/dir'),
    });
  });

  // Before, the path key kept only the later of the two.
  it('keeps two keys on one target as two entries', () => {
    const io = writeTsConfig({
      '@org/ui': ['libs/ui/index.ts'],
      '@legacy/ui': ['libs/ui/index.ts'],
    });
    const { paths: result } = readMappings(io, TSCONFIG);
    expect(result).toEqual({
      '@org/ui': path.join(ROOT, 'libs/ui/index.ts'),
      '@legacy/ui': path.join(ROOT, 'libs/ui/index.ts'),
    });
  });
});
