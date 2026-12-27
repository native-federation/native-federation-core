import * as path from 'path';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { readMappingVersion, versionMappingPackages } from './mapping-version.js';
import { mappingPackages } from './__test-helpers__/mapping-packages.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { MappingPackageConfig } from '../domain/config/federation-config.contract.js';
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

  it('reads a package.json that starts with a byte order mark', () => {
    const io = createMemoryIo()
      .setFile('/ws/libs/shared/package.json', '\uFEFF{ "version": "1.2.3" }')
      .setFile('/ws/package.json', JSON.stringify({ version: '9.9.9' }))
      .setFile('/ws/libs/shared/src/index.ts', '');
    expect(readMappingVersion(io, '/ws/libs/shared/src/index.ts', '/ws')).toBe('1.2.3');
  });

  // Reading on would take the version of the workspace.
  it('throws when a present package.json is malformed', () => {
    const io = createMemoryIo()
      .setFile('/ws/package.json', JSON.stringify({ version: '9.9.9' }))
      .setFile('/ws/libs/shared/package.json', '{ not json')
      .setFile('/ws/libs/shared/src/index.ts', '');
    expect(() => readMappingVersion(io, '/ws/libs/shared/src/index.ts', '/ws')).toThrow(
      `Could not read ${path.resolve('/ws/libs/shared/package.json')}: `
    );
  });
});

describe('versionMappingPackages', () => {
  type Cfg = Omit<MappingPackageConfig, 'entries'>;
  const cfg = (extra: Cfg = {}): Cfg => ({ singleton: true, strictVersion: true, ...extra });
  // `configs` by specifier; `declared` a package of every mapping under its name.
  const version = (
    io: MemoryIo,
    mappings: ImportToPath,
    configs: Record<string, Cfg> = {},
    declared?: Record<string, Cfg>
  ) =>
    mappingPackages(
      mappings,
      {
        ...Object.fromEntries(
          Object.entries(configs).map(([name, c]) => [name, { ...c, entries: { [name]: 'x' } }])
        ),
        ...Object.fromEntries(
          Object.entries(declared ?? {}).map(([name, c]) => [
            name,
            { ...c, entries: Object.fromEntries(Object.keys(mappings).map(k => [k, 'x'])) },
          ])
        ),
      },
      { io, workspaceRoot: '/ws' }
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

  // '' in the object means unset, as for a shared package's override.
  it("reads the disk for requiredVersion: { version: '' }", () => {
    const io = createMemoryIo().setFile(
      '/ws/libs/ui/package.json',
      JSON.stringify({ version: '1.2.3' })
    );
    const config = cfg({ requiredVersion: { version: '' } });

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

  // D17: the range is resolved here too, floored; 4.x derived '~1.2.3' at record time.
  it("derives the floored ~ from the library's version", () => {
    const io = createMemoryIo().setFile(
      '/ws/libs/ui/package.json',
      JSON.stringify({ version: '1.2.3' })
    );

    expect(version(io, { '@org/ui': '/ws/libs/ui/index.ts' })['@org/ui']).toMatchObject({
      version: '1.2.3',
      requiredVersion: '~1.2.0',
    });
  });

  // D62: 4.x published a range written as the version as the record's version, read '' and
  // 'auto' as unset, and published a library's '1.0' as it was. A top-level version is what the
  // package provides, so only the object form reads 'auto' and '' as unset; it is checked even
  // when requiredVersion: { version } overrides it. A JS config may pass null.
  it.each([
    ['a written version', cfg({ version: '^2.0.0' }), createMemoryIo()],
    ["a written 'auto'", cfg({ version: 'auto' }), createMemoryIo()],
    ["a written ''", cfg({ version: '' }), createMemoryIo()],
    ['a written null', cfg({ version: null as unknown as string }), createMemoryIo()],
    [
      "a written 'auto' beside an override",
      cfg({ version: 'auto', requiredVersion: { version: '1.0.0' } }),
      createMemoryIo(),
    ],
    [
      "the library's",
      cfg(),
      createMemoryIo().setFile('/ws/libs/ui/package.json', JSON.stringify({ version: '1.0' })),
    ],
  ])(
    'throws for %s that is not exact, naming the package and where to fix it',
    (_label, config, io) => {
      expect(() =>
        version(io, { '@org/ui': '/ws/libs/ui/index.ts' }, { '@org/ui': config })
      ).toThrow(
        /^Shared mapping package '@org\/ui' has version .*, which is not an exact version\. Set an exact version such as '1\.2\.3' in its package\.json or as version, or leave version out\.$/
      );
    }
  );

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
        "library's, or set one with .patch(['@org/ui'], { version }), written after any " +
        '.package() that groups it.'
    );
  });

  // F14-30 (a): `.patch` takes the `*` key, never a name it yields.
  it('names the * key a versionless package is a match of', () => {
    const io = createMemoryIo().setFile('/ws/package.json', JSON.stringify({ name: 'shell' }));
    const packages: Record<string, MappingPackageConfig> = {
      '@org/ui/*': { entries: { '@org/ui/*': 'libs/ui/*' } },
    };

    expect(() =>
      versionMappingPackages(
        io,
        {
          '@org/ui/button': {
            singleton: true,
            strictVersion: true,
            entryPoints: { '@org/ui/button': '/ws/libs/ui/button/index.ts' },
          },
        },
        '/ws',
        () => Object.keys(packages)[0]!
      )
    ).toThrow(".patch(['@org/ui/*'], { version }), written after");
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
