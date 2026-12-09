import { describe, expect, it, vi, afterEach } from 'vitest';
import { readMappingVersion, versionMappingPackages } from './mapping-version.js';
import { resolveMappingPackages } from './mapping-utils.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { logger } from '../utils/logger.js';
import type {
  NormalizedMappingConfig,
  NormalizedSharedMappingConfigs,
} from '../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';

afterEach(() => vi.restoreAllMocks());

describe('readMappingVersion', () => {
  it('returns the version from the nearest package.json walking up', () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', JSON.stringify({ version: '1.2.3' }))
      .setFile('/ws/libs/shared/src/lib/index.ts', '');
    expect(readMappingVersion(io, '/ws/libs/shared/src/lib/index.ts', '/ws')).toBe('1.2.3');
  });

  it('returns the version when package.json sits next to the entry file', () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', JSON.stringify({ version: '4.5.6' }))
      .setFile('/ws/libs/shared/index.ts', '');
    expect(readMappingVersion(io, '/ws/libs/shared/index.ts', '/ws')).toBe('4.5.6');
  });

  it('falls back to the workspace package.json when no closer one is found', () => {
    const io = createMemoryIo()
      .setFile('/ws/package.json', JSON.stringify({ version: '9.9.9' }))
      .setFile('/ws/libs/shared/src/lib/index.ts', '');
    expect(readMappingVersion(io, '/ws/libs/shared/src/lib/index.ts', '/ws')).toBe('9.9.9');
  });

  it('skips a package.json without a version and keeps walking up', () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', JSON.stringify({ name: 'shared' }))
      .setFile('/ws/package.json', JSON.stringify({ version: '7.0.0' }))
      .setFile('/ws/libs/shared/src/index.ts', '');
    expect(readMappingVersion(io, '/ws/libs/shared/src/index.ts', '/ws')).toBe('7.0.0');
  });

  it('returns "" when no package.json exists at or above the entry', () => {
    const io = createMemoryIo().setFile('/ws/libs/shared/src/index.ts', '');
    expect(readMappingVersion(io, '/ws/libs/shared/src/index.ts', '/ws')).toBe('');
  });

  it('does not walk above workspaceRoot', () => {
    const io = createMemoryIo()
      .setFile('/outer/package.json', JSON.stringify({ version: 'should-not-be-used' }))
      .setFile('/outer/ws/libs/shared/src/index.ts', '');
    expect(readMappingVersion(io, '/outer/ws/libs/shared/src/index.ts', '/outer/ws')).toBe('');
  });

  it('warns and returns "" when a present package.json is malformed', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', '{ not json')
      .setFile('/ws/libs/shared/src/index.ts', '');
    expect(readMappingVersion(io, '/ws/libs/shared/src/index.ts', '/ws')).toBe('');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to parse'));
  });
});

describe('versionMappingPackages', () => {
  const cfg = (extra: Partial<NormalizedMappingConfig> = {}): NormalizedMappingConfig => ({
    singleton: true,
    strictVersion: true,
    ...extra,
  });
  const version = (
    io: MemoryIo,
    mappings: ImportToPath,
    sharedMappingsConfig: NormalizedSharedMappingConfigs = {},
    sharedMappingPackages?: NormalizedSharedMappingConfigs
  ) =>
    versionMappingPackages(
      io,
      resolveMappingPackages(mappings, { sharedMappingsConfig, sharedMappingPackages }),
      '/ws'
    );
  const versions = (packages: ReturnType<typeof version>) =>
    Object.fromEntries(Object.entries(packages).map(([name, pkg]) => [name, pkg.version]));

  it("takes the library's package.json version", () => {
    const io = createMemoryIo()
      .setFile('/ws/package.json', JSON.stringify({ version: '9.0.0' }))
      .setFile('/ws/libs/ui/package.json', JSON.stringify({ version: '1.2.3' }));

    expect(versions(version(io, { '@org/ui': '/ws/libs/ui/src/index.ts' }))).toEqual({
      '@org/ui': '1.2.3',
    });
  });

  it("takes the root's version when the library has none", () => {
    const io = createMemoryIo()
      .setFile('/ws/package.json', JSON.stringify({ version: '9.0.0' }))
      .setFile('/ws/libs/ui/package.json', JSON.stringify({ name: '@org/ui' }));

    expect(versions(version(io, { '@org/ui': '/ws/libs/ui/src/index.ts' }))).toEqual({
      '@org/ui': '9.0.0',
    });
  });

  it.each([
    ['version', cfg({ version: '3.0.0' })],
    ['requiredVersion: { version }', cfg({ requiredVersion: { version: '3.0.0', range: '^' } })],
    // The explicit object form drives the version ahead of a written one, as in 4.x.
    ['both', cfg({ version: '2.0.0', requiredVersion: { version: '3.0.0' } })],
  ])('takes an explicit %s without reading the disk', (_label, config) => {
    const io = createMemoryIo();
    const isFile = vi.spyOn(io, 'isFile');

    expect(
      versions(version(io, { '@org/ui': '/ws/libs/ui/index.ts' }, { '@org/ui': config }))
    ).toEqual({ '@org/ui': '3.0.0' });
    expect(isFile).not.toHaveBeenCalled();
  });

  // An empty version cannot be negotiated, so a written one reads the disk like a missing one.
  it.each([
    ['version', cfg({ version: '' })],
    ['requiredVersion: { version }', cfg({ requiredVersion: { version: '' } })],
  ])('reads the disk for an empty %s', (_label, config) => {
    const io = createMemoryIo().setFile(
      '/ws/libs/ui/package.json',
      JSON.stringify({ version: '1.2.3' })
    );

    expect(
      versions(version(io, { '@org/ui': '/ws/libs/ui/index.ts' }, { '@org/ui': config }))
    ).toEqual({ '@org/ui': '1.2.3' });
  });

  it("reads the disk for requiredVersion: { version: 'auto' }", () => {
    const io = createMemoryIo().setFile(
      '/ws/libs/ui/package.json',
      JSON.stringify({ version: '1.2.3' })
    );
    const config = cfg({ requiredVersion: { version: 'auto', range: '^' } });

    expect(
      versions(version(io, { '@org/ui': '/ws/libs/ui/index.ts' }, { '@org/ui': config }))
    ).toEqual({ '@org/ui': '1.2.3' });
  });

  // The source entry is the one named like the package, else the first: packageSources' rule.
  describe('a declared package', () => {
    const lib = {
      '@org/lib': '/ws/libs/lib/index.ts',
      '@org/lib/testing': '/ws/libs/testing/index.ts',
    };

    it("gives every entry the source entry's version, whatever a sibling reads", () => {
      const io = createMemoryIo()
        .setFile('/ws/libs/lib/package.json', JSON.stringify({ version: '1.0.0' }))
        .setFile('/ws/libs/testing/package.json', JSON.stringify({ version: '2.0.0' }));

      expect(versions(version(io, lib, {}, { '@org/lib': cfg() }))).toEqual({
        '@org/lib': '1.0.0',
      });
    });

    it('versions from a versioned source with a versionless sibling', () => {
      const io = createMemoryIo().setFile(
        '/ws/libs/lib/package.json',
        JSON.stringify({ version: '1.0.0' })
      );

      expect(versions(version(io, lib, {}, { '@org/lib': cfg() }))).toEqual({
        '@org/lib': '1.0.0',
      });
    });

    it('throws for a versionless source with a versioned sibling, naming the package', () => {
      const io = createMemoryIo().setFile(
        '/ws/libs/testing/package.json',
        JSON.stringify({ version: '2.0.0' })
      );

      expect(() => version(io, lib, {}, { '@org/lib': cfg() })).toThrow(
        "- '@org/lib', read from libs/lib\n"
      );
    });

    it('takes the first entry as source when none is named like the package', () => {
      const io = createMemoryIo().setFile(
        '/ws/libs/b/package.json',
        JSON.stringify({ version: '4.0.0' })
      );
      const entries = {
        '@org/data/b': '/ws/libs/b/index.ts',
        '@org/data/a': '/ws/libs/a/index.ts',
      };

      expect(versions(version(io, entries, {}, { '@org/data': cfg() }))).toEqual({
        '@org/data': '4.0.0',
      });
    });
  });

  // One error for all of them: a root package.json without a version leaves every package bare.
  it('throws once, listing every package without a version and the fixes', () => {
    const io = createMemoryIo()
      .setFile('/ws/package.json', JSON.stringify({ name: 'shell' }))
      .setFile('/ws/libs/data/package.json', JSON.stringify({ version: '2.0.0' }));

    expect(() =>
      version(io, {
        '@org/ui': '/ws/libs/ui/src/index.ts',
        '@org/data': '/ws/libs/data/index.ts',
        '@org/auth': '/ws/libs/auth/index.ts',
      })
    ).toThrow(
      'These shared mapping packages have no version: no package.json from their library up to ' +
        'the workspace root sets one.\n' +
        "- '@org/ui', read from libs/ui/src\n" +
        "- '@org/auth', read from libs/auth\n" +
        'Add a version to the workspace root package.json, which covers all of them, or to each ' +
        "library's, or set one with .patch(['@org/ui'], { version })."
    );
  });

  it('keeps strictVersion: false, which only relaxes the runtime check', () => {
    const io = createMemoryIo().setFile('/ws/package.json', JSON.stringify({ version: '1.0.0' }));
    const packages = version(
      io,
      { '@org/ui': '/ws/libs/ui/index.ts' },
      { '@org/ui': cfg({ strictVersion: false }) }
    );

    expect(packages['@org/ui']).toMatchObject({ version: '1.0.0', strictVersion: false });
  });
});
