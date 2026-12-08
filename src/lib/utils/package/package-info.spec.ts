import { describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { getPackageInfo, findDepPackageJson, installedVersions } from './package-info.js';
import { createPackageJsonRepository } from '../io/package-json-repository.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { createMemoryIo } from '../io/__test-helpers__/memory-io.js';
import { logger } from '../logger.js';

const WS = path.resolve('/ws');

// Normalize records each package's own package.json; these rows look it up the same way.
const own = (repo: PackageJsonRepository, name: string) =>
  repo.findDepPackageJson(name, WS) ?? undefined;

const seededRepo = () => {
  const io = createMemoryIo()
    .setFile(path.join(WS, 'package.json'), JSON.stringify({ dependencies: { react: '18.0.0' } }))
    .setFile(
      path.join(WS, 'node_modules/react/package.json'),
      JSON.stringify({ version: '18.0.0', module: './index.mjs' })
    );
  return createPackageJsonRepository(io);
};

describe('package-info facade (with injected repository)', () => {
  it('getPackageInfo resolves an installed dependency', () => {
    const info = getPackageInfo('react', own(seededRepo(), 'react'), seededRepo(), 'browser');
    expect(info).toMatchObject({ packageName: 'react', version: '18.0.0', esm: true });
  });

  it('findDepPackageJson locates the dependency package.json', () => {
    expect(findDepPackageJson('react', WS, seededRepo())).toBe(
      path.join(WS, 'node_modules/react/package.json')
    );
  });

  it('does not leak state across calls using independent repositories', () => {
    expect(
      getPackageInfo('react', own(seededRepo(), 'react'), seededRepo(), 'browser')
    ).not.toBeNull();
    // A fresh, empty repository must not see anything from the previous call.
    const empty = createPackageJsonRepository(createMemoryIo());
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(getPackageInfo('react', own(empty, 'react'), empty, 'browser')).toBeNull();
    vi.restoreAllMocks();
  });

  it('getPackageInfo warns with an actionable hint when nothing resolves', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const empty = createPackageJsonRepository(createMemoryIo());

    expect(getPackageInfo('react', own(empty, 'react'), empty, 'browser')).toBeNull();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('No meta data found'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('fromPackageJson(...).skip([...])'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('into devDependencies'));
    warn.mockRestore();
  });

  it.each([
    ['maps to null', null],
    ['maps to an array with no valid target', ['../outside.js']],
  ])('getPackageInfo says the exports block an entry point the package %s', (_, target) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile(path.join(WS, 'package.json'), JSON.stringify({ dependencies: { lib: '1.0.0' } }))
      .setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '1.0.0', exports: { '.': target }, main: './index.js' })
      );
    const repo = createPackageJsonRepository(io);

    expect(getPackageInfo('lib', own(repo, 'lib'), repo, 'browser')).toBeNull();

    expect(warn).toHaveBeenCalledWith(
      'No meta data found for shared lib lib: its package.json exports blocks this entry point'
    );
    // A blocked entry point stays blocked wherever the package is listed in package.json.
    expect(warn).toHaveBeenCalledWith(
      "Exclude it with secondaries: { exclude: ['.'] } on 'lib', or remove 'lib' from shared"
    );
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  // `.skip()` takes whole packages, so a blocked subpath is excluded on its package.
  it('names an exclude of the subpath for a blocked secondary', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile(path.join(WS, 'package.json'), JSON.stringify({ dependencies: { lib: '1.0.0' } }))
      .setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({ version: '1.0.0', exports: { '.': './index.js', './sub': null } })
      );
    const repo = createPackageJsonRepository(io);

    expect(getPackageInfo('lib/sub', own(repo, 'lib'), repo, 'browser')).toBeNull();

    expect(warn).toHaveBeenCalledWith(
      "Exclude it with secondaries: { exclude: ['sub'] } on 'lib', or remove 'lib' from shared"
    );
    warn.mockRestore();
  });

  it('passes the platform through to the exports conditions', () => {
    const io = createMemoryIo()
      .setFile(path.join(WS, 'package.json'), JSON.stringify({ dependencies: { lib: '1.0.0' } }))
      .setFile(
        path.join(WS, 'node_modules/lib/package.json'),
        JSON.stringify({
          version: '1.0.0',
          exports: { node: './server.js', browser: './client.js' },
        })
      );
    const repo = createPackageJsonRepository(io);
    const lib = path.join(WS, 'node_modules/lib');

    expect(getPackageInfo('lib', own(repo, 'lib'), repo, 'node')?.entryPoint).toBe(
      path.join(lib, 'server.js')
    );
    expect(getPackageInfo('lib', own(repo, 'lib'), repo, 'browser')?.entryPoint).toBe(
      path.join(lib, 'client.js')
    );
  });
});

describe('installedVersions', () => {
  // A secondary records its package root's package.json, as normalize does.
  const at = (repo: PackageJsonRepository, ...names: string[]) =>
    Object.fromEntries(names.map(name => [name, { packageJson: own(repo, name) }]));

  const versionsIo = () =>
    createMemoryIo()
      .setFile(path.join(WS, 'package.json'), JSON.stringify({ dependencies: {} }))
      .setFile(
        path.join(WS, 'node_modules/@scope/lib/package.json'),
        JSON.stringify({ version: '2.5.0', module: './index.mjs' })
      )
      // Secondary entry points ship their own package.json, typically without a version:
      // the root's version is what PackageInfo records for them.
      .setFile(
        path.join(WS, 'node_modules/@scope/lib/testing/package.json'),
        JSON.stringify({ module: './index.mjs' })
      )
      .setFile(
        path.join(WS, 'node_modules/react/package.json'),
        JSON.stringify({ version: '18.0.0', module: './index.mjs' })
      );

  it('resolves each key to the installed version of its package root', () => {
    const repo = createPackageJsonRepository(versionsIo());

    expect(installedVersions(at(repo, '@scope/lib', '@scope/lib/testing', 'react'), repo)).toEqual({
      '@scope/lib': '2.5.0',
      '@scope/lib/testing': '2.5.0',
      react: '18.0.0',
    });
  });

  it('agrees with the version PackageInfo records, which is what the cache metadata stores', () => {
    const repo = createPackageJsonRepository(versionsIo());

    expect(installedVersions(at(repo, '@scope/lib'), repo)['@scope/lib']).toBe(
      getPackageInfo('@scope/lib', own(repo, '@scope/lib'), repo, 'browser')?.version
    );
  });

  it('maps a package without a package.json to an empty string', () => {
    const repo = createPackageJsonRepository(versionsIo());

    expect(installedVersions({ 'not-installed': {} }, repo)).toEqual({ 'not-installed': '' });
  });

  it('maps a package.json without a version to an empty string', () => {
    const io = versionsIo().setFile(
      path.join(WS, 'node_modules/no-version/package.json'),
      JSON.stringify({ module: './index.mjs' })
    );

    const repo = createPackageJsonRepository(io);
    expect(installedVersions(at(repo, 'no-version'), repo)).toEqual({
      'no-version': '',
    });
  });

  it('reads each package.json once, not once per key', () => {
    const base = createPackageJsonRepository(versionsIo());
    const readJson = vi.fn(base.readJson);
    const repo = { ...base, readJson };

    installedVersions(
      at(base, '@scope/lib', '@scope/lib/testing', '@scope/lib/rxjs-interop', 'react'),
      repo
    );

    expect(readJson).toHaveBeenCalledTimes(2);
  });
});
