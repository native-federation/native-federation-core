import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { expandWildcardMapping, listedMappings, warnUnlistedWildcards } from './expand-mappings.js';
import { mappingEntryOf } from './select-mappings.js';
import type { UnresolvedFederationConfig } from '../domain/config/federation-config.contract.js';
import { TWO_KEY_ORDERS } from './__test-helpers__/two-keys.js';
import { matchMapping } from './match-mapping.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import { logger } from '../utils/logger.js';

const WS = path.resolve('/ws');
const abs = (p: string) => path.join(WS, p);

describe('expandWildcardMapping', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The tsconfig shape where the wildcard stops at a directory. The expanded import names must
  // be the ones matchMapping derives ('@org/ui/button'), not the raw captured path
  // ('@org/ui/button/index.ts') — otherwise the import map advertises specifiers no remote
  // ever requests, which is silent breakage.
  it('names a bare-directory wildcard the way the reachability walk does', () => {
    const io = createMemoryIo()
      .setFile(abs('libs/ui/button/index.ts'), '')
      .setFile(abs('libs/ui/card/index.ts'), '');

    const mappedPath = abs('libs/ui/*');
    const result = expandWildcardMapping(mappedPath, '@org/ui/*', { io, workspaceRoot: WS });

    expect(result).toEqual({
      '@org/ui/button': abs('libs/ui/button/index.ts'),
      '@org/ui/card': abs('libs/ui/card/index.ts'),
    });

    for (const [importName, file] of Object.entries(result)) {
      expect(matchMapping(file, { [mappedPath]: '@org/ui/*' })).toBe(importName);
    }
  });

  it('strips the extension from a non-barrel module', () => {
    const io = createMemoryIo().setFile(abs('libs/ui/button.ts'), '');

    expect(expandWildcardMapping(abs('libs/ui/*'), '@org/ui/*', { io, workspaceRoot: WS })).toEqual(
      { '@org/ui/button': abs('libs/ui/button.ts') }
    );
  });

  it('keeps the pattern suffix shape working', () => {
    const io = createMemoryIo().setFile(abs('libs/ui/button/src/index.ts'), '');

    expect(
      expandWildcardMapping(abs('libs/ui/*/src/index.ts'), '@org/ui/*', { io, workspaceRoot: WS })
    ).toEqual({ '@org/ui/button': abs('libs/ui/button/src/index.ts') });
  });

  // '**' is a globstar only on a segment of its own, so a prefix that stops mid-segment has to
  // be widened back to its directory before globbing: 'libs/ui-**' reads as 'libs/ui-*' and
  // matches nothing a level down, and a glob that lists nothing throws.
  it('expands a wildcard whose prefix stops mid-segment', () => {
    const io = createMemoryIo()
      .setFile(abs('libs/ui-button/src/index.ts'), '')
      .setFile(abs('libs/ui-card/src/index.ts'), '')
      .setFile(abs('libs/data-access/src/index.ts'), '');

    expect(
      expandWildcardMapping(abs('libs/ui-*/src/index.ts'), '@org/ui-*', { io, workspaceRoot: WS })
    ).toEqual({
      '@org/ui-button': abs('libs/ui-button/src/index.ts'),
      '@org/ui-card': abs('libs/ui-card/src/index.ts'),
    });
  });

  // The widened glob reaches further than the mapping does, so matchMapping still has to be
  // the thing that decides membership.
  it('ignores siblings the widened glob picks up but the prefix excludes', () => {
    const io = createMemoryIo()
      .setFile(abs('libs/ui-button/src/index.ts'), '')
      .setFile(abs('libs/other/nested/src/index.ts'), '');

    expect(
      expandWildcardMapping(abs('libs/ui-*/src/index.ts'), '@org/ui-*', { io, workspaceRoot: WS })
    ).toEqual({ '@org/ui-button': abs('libs/ui-button/src/index.ts') });
  });

  // Installed packages are modules with barrel-shaped specifiers, so nothing downstream would
  // reject '@org/ui/node_modules/lodash' — the glob has to not see them in the first place.
  it('does not expand into nested node_modules', () => {
    const io = createMemoryIo()
      .setFile(abs('libs/ui/button/index.ts'), '')
      .setFile(abs('libs/ui/node_modules/lodash/index.js'), '');

    expect(expandWildcardMapping(abs('libs/ui/*'), '@org/ui/*', { io, workspaceRoot: WS })).toEqual(
      { '@org/ui/button': abs('libs/ui/button/index.ts') }
    );
  });

  // A '**/*' glob sees the whole subtree, so everything that is not a module has to be dropped
  // — the reachability walk can only ever yield modules.
  it('skips files that are not modules', () => {
    const io = createMemoryIo()
      .setFile(abs('libs/ui/button/index.ts'), '')
      .setFile(abs('libs/ui/README.md'), '')
      .setFile(abs('libs/ui/theme.scss'), '')
      .setFile(abs('libs/ui/button/index.d.ts'), '');

    expect(expandWildcardMapping(abs('libs/ui/*'), '@org/ui/*', { io, workspaceRoot: WS })).toEqual(
      { '@org/ui/button': abs('libs/ui/button/index.ts') }
    );
  });

  // A glob cannot tell a public entry point from an implementation file, so it only accepts
  // entry-point-shaped specifiers: a dot left after extension stripping means the latter.
  it('skips implementation files whose specifier keeps a dot', () => {
    const io = createMemoryIo()
      .setFile(abs('libs/ui/button/index.ts'), '')
      .setFile(abs('libs/ui/button/button.component.ts'), '')
      .setFile(abs('libs/ui/button/button.spec.ts'), '')
      .setFile(abs('libs/ui/card.service.ts'), '');

    expect(expandWildcardMapping(abs('libs/ui/*'), '@org/ui/*', { io, workspaceRoot: WS })).toEqual(
      { '@org/ui/button': abs('libs/ui/button/index.ts') }
    );
  });

  // The listing throws for it: a glob that names no entry lists nothing.
  it('expands to nothing when only implementation files matched', () => {
    const io = createMemoryIo().setFile(abs('libs/ui/button/button.component.ts'), '');

    const result = expandWildcardMapping(abs('libs/ui/*'), '@org/ui/*', { io, workspaceRoot: WS });

    expect(result).toEqual({});
  });

  // Inserted out of order: the memory port returns insertion order, so the winner is only
  // stable if expandWildcardMapping sorts ('.' sorts before '/').
  it('keeps the first of two files resolving to the same import, and warns', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const io = createMemoryIo()
      .setFile(abs('libs/ui/button/index.ts'), '')
      .setFile(abs('libs/ui/button.ts'), '');

    const result = expandWildcardMapping(abs('libs/ui/*'), '@org/ui/*', { io, workspaceRoot: WS });

    expect(result).toEqual({ '@org/ui/button': abs('libs/ui/button.ts') });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('duplicate imports'));
  });

  // File paths, not import names: 'a-b/index.ts' < 'a/index.ts', but '@org/ui/a' < '@org/ui/a-b'.
  it('returns entries in file path order, whatever order the port returns', () => {
    const io = createMemoryIo()
      .setFile(abs('libs/ui/a/index.ts'), '')
      .setFile(abs('libs/ui/a-b/index.ts'), '');

    const result = expandWildcardMapping(abs('libs/ui/*'), '@org/ui/*', { io, workspaceRoot: WS });

    expect(Object.keys(result)).toEqual(['@org/ui/a-b', '@org/ui/a']);
  });
});

describe('listedMappings', () => {
  type Packages = UnresolvedFederationConfig['mappingPackages'];

  const list = (packages: Packages, files: readonly string[] = []) => {
    const io = createMemoryIo();
    for (const file of files) io.setFile(abs(file), '');
    const globFiles = vi.spyOn(io, 'globFiles');
    const table = Object.fromEntries(
      Object.values(packages).flatMap(pkg =>
        Object.entries(pkg.entries).map(([key, entryPath]) => [key, abs(entryPath)])
      )
    );
    const listed = () =>
      listedMappings(table, packages, mappingEntryOf(packages), { io, workspaceRoot: WS });
    return { listed, globFiles };
  };
  const own = (keys: Readonly<Record<string, string>>, secondaries = {}): Packages =>
    Object.fromEntries(
      Object.entries(keys).map(([k, p]) => [k, { entries: { [k]: p }, secondaries }])
    );

  // An entry key is never checked against a file; the walk or the bundler names a missing one.
  it('lists each literal entry key, and no * entry without glob', () => {
    const { listed, globFiles } = list(
      own({ '@org/ui': 'libs/ui/index.ts', '@org/feature/*': 'libs/feature/*/index.ts' }),
      ['libs/feature/a/index.ts']
    );

    expect(listed()).toEqual({ '@org/ui': abs('libs/ui/index.ts') });
    expect(globFiles).not.toHaveBeenCalled();
  });

  // D40: before, the later key won.
  it.each(TWO_KEY_ORDERS)(
    'lists the file TypeScript resolves: %s',
    (_, { files, keys, specifier, resolves }) => {
      expect(list(own(keys, { glob: true }), files).listed()[specifier]).toBe(abs(resolves));
    }
  );

  // D35: the owning '@org/ui/*' maps '@org/ui/src/button' to libs/ui/src/src/button, which TypeScript
  // never resolves, so the candidate '@org/*' globbed is not listed and nothing warns.
  it('drops a glob candidate whose owning entry names no file', () => {
    const { listed } = list(
      own({ '@org/ui/*': 'libs/ui/src/*', '@org/*': 'libs/*' }, { glob: true }),
      ['libs/ui/src/button.ts']
    );

    expect(listed()).toEqual({ '@org/ui/button': abs('libs/ui/src/button.ts') });
  });

  // One message for both: nothing on disk, or only files whose names are no entry point.
  it.each([
    ['no file', 'libs/ui/*/index.ts', []],
    ['only implementation files', 'libs/ui/*', ['libs/ui/button/button.component.ts']],
  ])('throws when a glob over a * entry finds %s', (_, entryPath, files) => {
    const { listed } = list(own({ '@org/ui/*': entryPath }, { glob: true }), files);

    expect(listed).toThrow(
      "'@org/ui/*' in mapping package '@org/ui/*' lists no entry point: glob found no module its " +
        'path names, or only files whose names keep a dot. Give the library an index file, or ' +
        "drop glob from '@org/ui/*'."
    );
  });

  // D35: a forced resolve through the entry, no read of the folder.
  it('lists a literal include through its own * entry without a glob', () => {
    const { listed, globFiles } = list(
      own({ '@org/ui/*': 'libs/ui/*/index.ts' }, { include: ['@org/ui/icons/home'] }),
      ['libs/ui/icons/home/index.ts']
    );

    expect(listed()).toEqual({ '@org/ui/icons/home': abs('libs/ui/icons/home/index.ts') });
    expect(globFiles).not.toHaveBeenCalled();
  });

  it.each([
    ['names no file', own({ '@org/ui/*': 'libs/ui/*/index.ts' }, { include: ['@org/ui/nope'] })],
    [
      'another package yields',
      {
        '@org/ui': {
          entries: { '@org/ui': 'libs/ui/index.ts' },
          secondaries: { include: ['@org/data'] },
        },
        '@org/data': { entries: { '@org/data': 'libs/data/index.ts' } },
      },
    ],
  ])('throws for a literal include its package cannot yield: it %s', (_, packages) => {
    const { listed } = list(packages, ['libs/ui/index.ts', 'libs/data/index.ts']);

    expect(listed).toThrow(
      /^Could not resolve '@org\/(ui\/nope|data)' in mapping package '@org\/ui(\/\*)?'\.$/
    );
  });

  // S06-R6
  it('does not check an include an exclude matches', () => {
    const { listed } = list(
      own({ '@org/ui': 'libs/ui/index.ts' }, { include: ['@org/nope'], exclude: ['@org/nope'] })
    );

    expect(listed()).toEqual({ '@org/ui': abs('libs/ui/index.ts') });
  });

  // S06-R1: a * include filters what is listed or reached.
  it('lists nothing for a * include', () => {
    const { listed, globFiles } = list(
      own({ '@org/ui/*': 'libs/ui/*/index.ts' }, { include: ['@org/ui/*'] }),
      ['libs/ui/a/index.ts']
    );

    expect(listed()).toEqual({});
    expect(globFiles).not.toHaveBeenCalled();
  });
});

describe('warnUnlistedWildcards', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names the glob patch for a package whose * entries nothing lists', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    warnUnlistedWildcards({
      '@org/ui/*': { entries: { '@org/ui/*': 'libs/ui/*' } },
      '@org/kit/*': { entries: { '@org/kit/*': 'libs/kit/*' }, secondaries: { glob: true } },
      '@org/data': { entries: { '@org/data': 'libs/data/index.ts' } },
    });

    expect(warn.mock.calls).toEqual([
      [
        "Mapping package '@org/ui/*' publishes nothing of '@org/ui/*': with ignoreUnusedDeps: " +
          'false nothing is walked, so only glob lists their matches. Add ' +
          ".patch(['@org/ui/*'], { secondaries: { glob: true } }).",
      ],
    ]);
  });
});
