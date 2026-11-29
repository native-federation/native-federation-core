// The unused-dependency scan on a real sheriff run. Every other spec feeds canned ProjectData, so
// these rows are the only ones that pin what sheriff itself reports and how core reads it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getUsedDependenciesFactory } from './get-used-dependencies.js';
import { SHERIFF_WORKSPACE } from './__test-helpers__/sheriff-workspace.js';

describe('workspace scan on a real sheriff run', () => {
  let root: string;
  let sharedMappings: Record<string, string>;

  beforeAll(() => {
    // Realpath'd: sheriff and core both compare resolved paths against this root.
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-workspace-scan-')));
    for (const [file, content] of Object.entries(SHERIFF_WORKSPACE)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    sharedMappings = {
      [path.join(root, 'libs/ui/index.ts')]: '@org/ui',
      [path.join(root, 'libs/kit/index.ts')]: '@org/kit',
      [path.join(root, 'libs/kit/sub/index.ts')]: '@org/kit/sub',
    };
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const scan = (...entries: string[]) =>
    getUsedDependenciesFactory(root, entries)({ sharedMappings });

  // Installed (pkg-a) and missing (missing-pkg) packages both count; sheriff does not report
  // require(), so cjs-pkg is not used.
  it('collects packages from static, type-only and dynamic imports, not from require()', () => {
    expect([...scan('src/main.ts').external]).toEqual([
      'pkg-a',
      'missing-pkg',
      'shared-pkg',
      'lazy-pkg',
    ]);
  });

  it('keeps mappings reached by an alias, a type-only alias, and a specifier inside a mapping', () => {
    expect(scan('src/main.ts').internal).toEqual({
      [path.join(root, 'libs/ui/index.ts')]: '@org/ui',
      [path.join(root, 'libs/kit/index.ts')]: '@org/kit',
      [path.join(root, 'libs/kit/sub/index.ts')]: '@org/kit/sub',
    });
  });

  // sheriff drops these subpaths for their extension; the backfill reads them from the source of
  // files inside a mapping only, and never as packages.
  it('reports .json and .css subpaths only from inside a mapping, never as external', () => {
    const used = scan('src/main.ts');

    expect(used.mappingImports).toEqual(
      new Map([
        ['@org/kit/theme.json', 'libs/ui/index.ts'],
        ['pkg-a/config.json', 'libs/ui/index.ts'],
        ['@org/kit/sub', 'libs/kit/index.ts'],
      ])
    );
    expect([...used.external].filter(s => /\.(json|css)$/.test(s))).toEqual([]);
  });

  // The per-entry results are merged in entry order; a file both entries reach keeps the place
  // the first entry gave it, so the first entry's mapping files are the first importers.
  it('merges two entries that share a file in entry order', () => {
    const both = scan('src/main.ts', 'src/other.ts');
    const otherFirst = scan('src/other.ts', 'src/main.ts');

    expect([...both.external]).toEqual([
      'pkg-a',
      'missing-pkg',
      'shared-pkg',
      'lazy-pkg',
      'other-pkg',
    ]);
    expect([...otherFirst.external]).toEqual([
      'other-pkg',
      'shared-pkg',
      'pkg-a',
      'missing-pkg',
      'lazy-pkg',
    ]);
    expect(both.mappingImports?.get('pkg-a/config.json')).toBe('libs/ui/index.ts');
    expect(otherFirst.mappingImports?.get('pkg-a/config.json')).toBe('libs/kit/index.ts');
  });
});
