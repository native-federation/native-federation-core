// The workspace-graph golden, a sibling of provider-goldens.spec.ts in the same format: what the
// sheriff backing answers, from real sheriff runs over SHERIFF_WORKSPACE, as canonical JSON with
// posix paths relative to the workspace root. The v5 navigator is checked against this file.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getProjectData } from '@sheriff-arch/sheriff-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { sheriffImports } from './discovery/sheriff-imports.js';
import { SHERIFF_WORKSPACE } from './__test-helpers__/sheriff-workspace.js';

const GOLDENS = './__test-helpers__/discovery-goldens';

function canonical(value: unknown): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map(k => [k, sortKeys((v as Record<string, unknown>)[k])])
    );
  };
  return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

describe('workspace-graph golden', () => {
  let root: string;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-workspace-golden-')));
    for (const [file, content] of Object.entries(SHERIFF_WORKSPACE)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Entry orders: the file list is ordered, because the first importer wins downstream.
  const FIXTURES: Record<string, string[]> = {
    'main, then other': ['src/main.ts', 'src/other.ts'],
    'other, then main': ['src/other.ts', 'src/main.ts'],
  };

  // The file list in merge order, and every file's edges in the order imports() answers them.
  function graphOf(entries: string[]) {
    const rel = (p: string) => path.relative(root, p).split(path.sep).join('/');
    const workspace = sheriffImports(
      getProjectData,
      root,
      entries.map(e => path.join(root, e))
    );
    const files = workspace.files.map(name => path.join(root, name));
    return {
      files: files.map(rel),
      imports: Object.fromEntries(
        files.map(file => [
          rel(file),
          workspace
            .imports(file)
            .map(e => ({ specifier: e.specifier, file: e.file && rel(e.file) })),
        ])
      ),
    };
  }

  it('answers each scanned file with its import edges', async () => {
    const golden = Object.fromEntries(
      Object.entries(FIXTURES).map(([name, entries]) => [name, graphOf(entries)])
    );
    await expect(canonical(golden)).toMatchFileSnapshot(`${GOLDENS}/workspace-graph.json`);
  });
});
