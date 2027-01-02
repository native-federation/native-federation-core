import { describe, expect, it, vi } from 'vitest';
import {
  affectedSharedKeys,
  linkedContentSignals,
  linkedSharedDirsCore,
  resolveSharedPackageDirs,
  sharedMappingDirs,
} from './resolve-shared-dirs.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { clustered } from '../../config/__test-helpers__/shared-packages.js';
import { mappingPackages } from '../../config/__test-helpers__/mapping-packages.js';

describe('affectedSharedKeys', () => {
  const dirs = new Map([
    ['@scope/lib', '/dev/lib/dist'],
    ['tslib', '/ws/node_modules/tslib'],
  ]);

  it('flags a package when a modified file lives under its directory', () => {
    const io = createMemoryIo();
    const affected = affectedSharedKeys(['/dev/lib/dist/src/a.js'], dirs, io);
    expect([...affected]).toEqual(['@scope/lib']);
  });

  it('resolves symlinked modified paths before matching', () => {
    const io = createMemoryIo()
      .setDir('/dev/lib/dist')
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib/dist');
    const affected = affectedSharedKeys(['/ws/node_modules/@scope/lib/src/a.js'], dirs, io);
    expect([...affected]).toEqual(['@scope/lib']);
  });

  it('flags a package whose folder is gone, below a linked node_modules', () => {
    const io = createMemoryIo()
      .setDir('/main/node_modules')
      .setSymlink('/ws/node_modules', '/main/node_modules')
      .setSymlink('/main/node_modules/lib', '/dev/lib/dist');
    const config = {
      shared: clustered({ lib: { packageJson: '/ws/node_modules/lib/package.json' } }),
    } as unknown as NormalizedFederationConfig;

    const modified = ['/ws/node_modules/lib/a.js'];
    const affected = affectedSharedKeys(modified, resolveSharedPackageDirs(config, io), io);
    expect([...affected]).toEqual(['lib']);
  });

  it('returns empty when no modified file matches a shared dir', () => {
    const io = createMemoryIo();
    expect(affectedSharedKeys(['/somewhere/else/a.js'], dirs, io).size).toBe(0);
    expect(affectedSharedKeys([], dirs, io).size).toBe(0);
  });

  it('does not match a sibling dir sharing a name prefix', () => {
    const io = createMemoryIo();
    const affected = affectedSharedKeys(['/dev/lib-extra/src/a.js'], dirs, io);
    expect(affected.size).toBe(0);
  });
});

describe('resolveSharedPackageDirs', () => {
  const config = {
    shared: clustered({
      '@scope/lib': { packageJson: '/ws/node_modules/@scope/lib/package.json' },
      missing: {},
    }),
  } as unknown as NormalizedFederationConfig;

  it('maps each package to its realpath, following symlinks', () => {
    const io = createMemoryIo()
      .setDir('/dev/lib')
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib');

    const dirs = resolveSharedPackageDirs(config, io);
    expect(dirs.get('@scope/lib')).toBe('/dev/lib');
  });

  // The watch identity is the package: a secondary adds no key of its own.
  it('keys a package with a secondary once, by its name', () => {
    const io = createMemoryIo()
      .setDir('/dev/lib')
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib');
    const withSecondary = {
      shared: clustered({
        '@scope/lib': { packageJson: '/ws/node_modules/@scope/lib/package.json' },
        '@scope/lib/sub': { packageJson: '/ws/node_modules/@scope/lib/package.json' },
      }),
    } as unknown as NormalizedFederationConfig;

    expect([...resolveSharedPackageDirs(withSecondary, io)]).toEqual([['@scope/lib', '/dev/lib']]);
  });

  it('skips a package without a recorded package.json', () => {
    const dirs = resolveSharedPackageDirs(config, createMemoryIo());
    expect(dirs.has('missing')).toBe(false);
  });
});

describe('linkedSharedDirsCore', () => {
  // No option gates the result: whether to watch linked deps is the adapter's decision.
  // Each key with the package.json normalize recorded for it.
  const sharing = (packageJsons: Record<string, string>) =>
    ({
      shared: clustered(
        Object.fromEntries(
          Object.entries(packageJsons).map(([key, packageJson]) => [key, { packageJson }])
        )
      ),
    }) as unknown as NormalizedFederationConfig;

  it('returns realpath dirs of packages outside node_modules, deduped', () => {
    const io = createMemoryIo()
      .setDir('/dev/lib')
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib')
      .setSymlink('/ws/node_modules/@scope/lib/sub', '/dev/lib');
    const cfg = sharing({
      '@scope/lib': '/ws/node_modules/@scope/lib/package.json',
      // secondary resolves to the same main package dir (symlinked)
      '@scope/lib/sub': '/ws/node_modules/@scope/lib/package.json',
      tslib: '/ws/node_modules/tslib/package.json',
    });

    expect(linkedSharedDirsCore(cfg, io)).toEqual(['/dev/lib']);
  });

  // pnpm's default (isolated) nodeLinker symlinks *every* dependency into the virtual
  // store, so a bare lstat test classifies the whole graph as npm-linked. angular-adapter#130.
  it('does not treat a package-manager symlink into node_modules as linked', () => {
    const io = createMemoryIo()
      .setDir('/ws/node_modules/.pnpm/rxjs@7.8.1/node_modules/rxjs')
      .setDir('/dev/lib/dist')
      .setSymlink('/ws/node_modules/rxjs', '/ws/node_modules/.pnpm/rxjs@7.8.1/node_modules/rxjs')
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib/dist');
    const cfg = sharing({
      rxjs: '/ws/node_modules/rxjs/package.json',
      '@scope/lib': '/ws/node_modules/@scope/lib/package.json',
    });

    expect(linkedSharedDirsCore(cfg, io)).toEqual(['/dev/lib/dist']);
  });

  // The virtual store can sit above the Angular workspace root in a monorepo, so the
  // rule matches a node_modules segment anywhere rather than under workspaceRoot.
  it('rejects a store that sits above the workspace root', () => {
    const io = createMemoryIo()
      .setDir('/repo/node_modules/.pnpm/rxjs@7.8.1/node_modules/rxjs')
      .setSymlink(
        '/repo/apps/host/node_modules/rxjs',
        '/repo/node_modules/.pnpm/rxjs@7.8.1/node_modules/rxjs'
      );
    const cfg = sharing({ rxjs: '/repo/apps/host/node_modules/rxjs/package.json' });

    expect(linkedSharedDirsCore(cfg, io)).toEqual([]);
  });

  // Substring matching would read this checkout as an installed package and silently
  // switch the feature off for it.
  it('treats a checkout whose path merely contains the text node_modules as linked', () => {
    const io = createMemoryIo()
      .setDir('/dev/node_modules_backup/my-lib/dist')
      .setSymlink('/ws/node_modules/my-lib', '/dev/node_modules_backup/my-lib/dist');
    const cfg = sharing({ 'my-lib': '/ws/node_modules/my-lib/package.json' });

    expect(linkedSharedDirsCore(cfg, io)).toEqual(['/dev/node_modules_backup/my-lib/dist']);
  });

  // `npm link` installs two hops; realpath collapses both to the checkout, which carries
  // no node_modules segment.
  it('follows a two-hop npm-link chain to the dev checkout', () => {
    const io = createMemoryIo()
      .setDir('/dev/mylib-checkout/dist')
      .setSymlink('/ws/node_modules/my-lib', '/usr/lib/node_modules/my-lib')
      .setSymlink('/usr/lib/node_modules/my-lib', '/dev/mylib-checkout/dist');
    const cfg = sharing({ 'my-lib': '/ws/node_modules/my-lib/package.json' });

    expect(linkedSharedDirsCore(cfg, io)).toEqual(['/dev/mylib-checkout/dist']);
  });

  // A package placed with packageJson is no symlink, and still outside node_modules.
  it('lists a placed package that is no symlink, and gives it a content signal', () => {
    const io = createMemoryIo().setFile('/ws/vendor/lib/index.js', 'export {};');
    const cfg = sharing({
      lib: '/ws/vendor/lib/package.json',
      tslib: '/ws/node_modules/tslib/package.json',
    });

    expect(linkedSharedDirsCore(cfg, io)).toEqual(['/ws/vendor/lib']);
    const signals = linkedContentSignals(cfg.shared, io);
    expect(signals['lib']).not.toBe('');
    expect(signals['tslib']).toBe('');
  });
});

describe('sharedMappingDirs', () => {
  const dirsFor = (sharedMappings: Record<string, string>): string[] =>
    sharedMappingDirs({
      sharedMappings: mappingPackages(sharedMappings),
    } as unknown as NormalizedFederationConfig);

  // Each entry holds its absolute entry-point file.
  it('returns the source dir of each mapping entry point', () => {
    expect(
      dirsFor({
        '@apex/shell': '/ws/libs/shell/src/index.ts',
        '@apex/ui': '/ws/libs/ui/src/index.ts',
      })
    ).toEqual(['/ws/libs/shell/src', '/ws/libs/ui/src']);
  });

  it('dedupes libs that expose several entry points from one dir', () => {
    expect(
      dirsFor({
        '@apex/ui': '/ws/libs/ui/src/index.ts',
        '@apex/ui/testing': '/ws/libs/ui/src/testing.ts',
      })
    ).toEqual(['/ws/libs/ui/src']);
  });

  it('drops a mapping resolving into node_modules', () => {
    expect(
      dirsFor({
        '@apex/vendor': '/ws/node_modules/@apex/vendor/index.ts',
        '@apex/ui': '/ws/libs/ui/src/index.ts',
      })
    ).toEqual(['/ws/libs/ui/src']);
  });

  it('returns empty when nothing is mapped', () => {
    expect(dirsFor({})).toEqual([]);
  });
});

describe('linkedContentSignals', () => {
  const PACKAGE_JSONS: Record<string, string> = {
    '@scope/lib': '/ws/node_modules/@scope/lib/package.json',
    tslib: '/ws/node_modules/tslib/package.json',
  };
  const sharing = (...keys: string[]) =>
    clustered(Object.fromEntries(keys.map(key => [key, { packageJson: PACKAGE_JSONS[key] }])));

  it('emits a max-mtime signal for symlinked packages only', () => {
    const io = createMemoryIo()
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib')
      .setFile('/dev/lib/a.js', 'A')
      .setMtime('/dev/lib/a.js', 100)
      .setFile('/dev/lib/nested/b.js', 'B')
      .setMtime('/dev/lib/nested/b.js', 300)
      // tslib is a real (non-symlink) dir → no signal.
      .setFile('/ws/node_modules/tslib/index.js', 'T');

    const signals = linkedContentSignals(sharing('@scope/lib', 'tslib'), io);

    expect(signals['@scope/lib']).toBe('300');
    expect(signals['tslib']).toBe('');
  });

  it('tracks the newest mtime so an edit changes the signal', () => {
    const build = (mtime: number) =>
      linkedContentSignals(
        sharing('@scope/lib'),
        createMemoryIo()
          .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib')
          .setFile('/dev/lib/a.js', 'A')
          .setMtime('/dev/lib/a.js', mtime)
      )['@scope/lib'];

    expect(build(100)).toBe('100');
    expect(build(100)).toBe('100');
    expect(build(200)).not.toBe('100');
  });

  it('follows a symlinked file to its target mtime, not the link mtime', () => {
    const io = createMemoryIo()
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib')
      .setFile('/dev/lib/a.js', 'A')
      .setMtime('/dev/lib/a.js', 100)
      // b.js is itself a symlink; its target is newer than any lstat mtime in the dir.
      .setFile('/dev/lib/b.js', 'B')
      .setSymlink('/dev/lib/b.js', '/other/b-real.js')
      .setMtime('/dev/lib/b.js', 200)
      .setFile('/other/b-real.js', 'BR')
      .setMtime('/other/b-real.js', 500);

    const signals = linkedContentSignals(sharing('@scope/lib'), io);

    expect(signals['@scope/lib']).toBe('500');
  });

  it('gives a package-manager symlink into node_modules no signal', () => {
    const io = createMemoryIo()
      .setSymlink('/ws/node_modules/tslib', '/ws/node_modules/.pnpm/tslib@2.6.2/node_modules/tslib')
      .setFile('/ws/node_modules/.pnpm/tslib@2.6.2/node_modules/tslib/index.js', 'T')
      .setMtime('/ws/node_modules/.pnpm/tslib@2.6.2/node_modules/tslib/index.js', 900);

    expect(linkedContentSignals(sharing('tslib'), io)).toEqual({ tslib: '' });
  });

  // bundle-shared keeps only shared keys bare, so a dep installed inside the linked
  // checkout is compiled into the shared bundle and has to move the signal — an `npm install`
  // in the checkout changes the emitted bundle while the shared version stays put.
  it('includes a real nested node_modules in the signal', () => {
    const io = createMemoryIo()
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib')
      .setFile('/dev/lib/a.js', 'A')
      .setMtime('/dev/lib/a.js', 100)
      .setFile('/dev/lib/node_modules/dep/index.js', 'D')
      .setMtime('/dev/lib/node_modules/dep/index.js', 900);

    expect(linkedContentSignals(sharing('@scope/lib'), io)['@scope/lib']).toBe('900');
  });

  // io.isDirectory follows links, so descending one leaves the package. Deliberately not named
  // node_modules, so a skip by that name cannot pass this.
  it('does not descend a symlinked directory', () => {
    const io = createMemoryIo()
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib')
      .setFile('/dev/lib/a.js', 'A')
      .setMtime('/dev/lib/a.js', 100)
      // A symlinked dir: lstat reports the link, isDirectory follows it to a real dir.
      .setDir('/other/pkg')
      .setSymlink('/dev/lib/vendor', '/other/pkg')
      .setFile('/other/pkg/index.js', 'D')
      .setMtime('/other/pkg/index.js', 900);

    expect(linkedContentSignals(sharing('@scope/lib'), io)['@scope/lib']).toBe('100');
  });

  // Same guard, and the case that would otherwise not terminate: descending `self` reads
  // /dev/lib again, whose own `self` reads it again. Counting reads is what pins this down —
  // the signal alone stays 100 either way.
  it('does not follow a symlink pointing back at an ancestor', () => {
    const io = createMemoryIo()
      .setSymlink('/ws/node_modules/@scope/lib', '/dev/lib')
      .setFile('/dev/lib/a.js', 'A')
      .setMtime('/dev/lib/a.js', 100)
      .setSymlink('/dev/lib/self', '/dev/lib');
    const readDir = vi.spyOn(io, 'readDir');

    expect(linkedContentSignals(sharing('@scope/lib'), io)['@scope/lib']).toBe('100');
    expect(readDir).toHaveBeenCalledTimes(1);
  });
});
