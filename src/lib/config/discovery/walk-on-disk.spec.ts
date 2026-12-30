// The walk on a real disk, reading the files. walk.spec.ts feeds a canned scan.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { walk } from './walk.js';
import { walkImports } from './walk-imports.js';
import { mappingEntryOf } from '../select-mappings.js';
import type { ModuleAnalyzer } from '../../domain/core/analyzer.contract.js';
import { standInAnalyzer } from '../__test-helpers__/stand-in-analyzer.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { sharedPackageJsonRepository } from '../../utils/package/package-info.js';
import { writeSheriffWorkspace } from '../__test-helpers__/sheriff-workspace.js';

describe('workspace scan on a real disk', () => {
  let root: string;
  let dispose: () => void;
  let sharedMappings: Record<string, string>;
  let analyzer: ModuleAnalyzer;

  beforeAll(() => {
    ({ root, dispose } = writeSheriffWorkspace(fs, os.tmpdir(), 'nf-workspace-scan-'));
    analyzer = standInAnalyzer(nodeIo, path.join(root, 'tsconfig.json'));
    sharedMappings = {
      '@org/ui': path.join(root, 'libs/ui/index.ts'),
      '@org/kit': path.join(root, 'libs/kit/index.ts'),
      '@org/kit/sub': path.join(root, 'libs/kit/sub/index.ts'),
    };
  });

  afterAll(() => dispose());

  const scan = (...entries: string[]) =>
    walk(
      {
        io: nodeIo,
        repo: sharedPackageJsonRepository,
        analyzer,
      },
      {
        workspaceRoot: root,
        entryPoints: entries,
        externals: [],
        platform: 'browser',
        sharedMappings,
        lookup: mappingEntryOf(
          Object.fromEntries(
            Object.entries(sharedMappings).map(([key, file]) => [key, { entries: { [key]: file } }])
          )
        ),
        shared: {},
      },
      () => ({})
    );

  // The order sheriff scanned the files in on 4.x, without those only `import type` reaches (D39).
  it.each([
    [
      ['src/main.ts', 'src/other.ts'],
      ['src/main.ts', 'libs/ui/index.ts', 'src/shared.ts', 'src/lazy.ts', 'src/other.ts'],
    ],
    [
      ['src/other.ts', 'src/main.ts'],
      ['src/other.ts', 'src/shared.ts', 'src/main.ts', 'libs/ui/index.ts', 'src/lazy.ts'],
    ],
  ])('D39: from %j it visits %j', (entries, visited) => {
    const walked = walkImports(
      nodeIo,
      analyzer,
      entries.map(entry => path.join(root, entry)),
      analyzer.resolver()
    );
    expect([...walked.keys()]).toEqual(visited.map(file => path.join(root, file)));
  });

  // Installed (pkg-a) and missing (missing-pkg) packages both count.
  it('D32: collects packages from static and dynamic imports, and from require()', () => {
    expect([...scan('src/main.ts').reached]).toEqual([
      'pkg-a',
      'missing-pkg',
      'cjs-pkg',
      '@org/kit/theme.json',
      'shared-pkg',
      'lazy-pkg',
    ]);
  });

  // `@org/kit` is reached by `import type` alone, and `@org/kit/sub` only from its files.
  it('D39: keeps a mapping reached by an alias, not one reached only by a type-only alias', () => {
    expect(scan('src/main.ts').mappings).toEqual({
      '@org/ui': path.join(root, 'libs/ui/index.ts'),
    });
  });

  // core#135: libs/kit, walked as an entry point, imports libs/kit/sub both relatively and by its
  // specifier; only the specifier import publishes the sub mapping.
  it('marks a mapping another mapping imports by its specifier', () => {
    const used = scan('src/main.ts', 'libs/kit/index.ts');

    expect(used.mappings).toEqual({
      '@org/ui': path.join(root, 'libs/ui/index.ts'),
      '@org/kit/sub': path.join(root, 'libs/kit/sub/index.ts'),
    });
    expect([...used.mappingImports!]).toContainEqual([
      '@org/kit/sub',
      path.normalize('libs/kit/index.ts'),
    ]);
  });

  it('reports .json and .css subpaths from inside a mapping, and no installed one as a package', () => {
    const used = scan('src/main.ts');

    // An array, not a Map: toEqual ignores Map order, and the unresolvable-subpath warning logs
    // in this order.
    expect([...used.mappingImports!]).toEqual([
      ['@org/kit/theme.json', path.normalize('libs/ui/index.ts')],
      ['pkg-a/config.json', path.normalize('libs/ui/index.ts')],
    ]);
    // Installed nowhere, so it counts like missing-pkg; those of pkg-a lead to files that are no code.
    expect([...used.reached].filter(s => /\.(json|css)$/.test(s))).toEqual(['@org/kit/theme.json']);
  });

  // The per-entry results are merged in entry order; a file both entries reach keeps the place
  // the first entry gave it. src/other.ts's `/// <reference types="node" />` marks nothing (D39).
  it('D32: merges two entries that share a file in entry order', () => {
    const both = scan('src/main.ts', 'src/other.ts');
    const otherFirst = scan('src/other.ts', 'src/main.ts');

    expect([...both.reached]).toEqual([
      'pkg-a',
      'missing-pkg',
      'cjs-pkg',
      '@org/kit/theme.json',
      'shared-pkg',
      'lazy-pkg',
      'other-pkg',
    ]);
    expect([...otherFirst.reached]).toEqual([
      'other-pkg',
      'shared-pkg',
      'pkg-a',
      'missing-pkg',
      'cjs-pkg',
      '@org/kit/theme.json',
      'lazy-pkg',
    ]);
    expect(both.mappingImports?.get('pkg-a/config.json')).toBe(path.normalize('libs/ui/index.ts'));
    expect(otherFirst.mappingImports?.get('pkg-a/config.json')).toBe(
      path.normalize('libs/ui/index.ts')
    );
  });
});
