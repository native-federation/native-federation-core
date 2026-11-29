// The workspace-graph golden: what the sheriff backing answers, from real sheriff runs over
// SHERIFF_WORKSPACE, as canonical JSON with posix paths relative to the workspace root. It is a
// sheriff reference, not a navigator contract: edges come in sheriff's grouping order (resolved,
// then packages), sheriff drops require() and asset imports, and the file list belongs to the walk.
// contract/03 PR b2 compares the edge sets and names those differences.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getProjectData } from '@sheriff-arch/sheriff-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { sheriffImports } from './discovery/sheriff-imports.js';
import { writeSheriffWorkspace } from './__test-helpers__/sheriff-workspace.js';
import { canonical, GOLDENS, relativeTo } from './__test-helpers__/goldens.js';

describe('workspace-graph golden', () => {
  let root: string;
  let dispose: () => void;

  beforeAll(() => {
    ({ root, dispose } = writeSheriffWorkspace(fs, os.tmpdir(), 'nf-workspace-golden-'));
  });

  afterAll(() => dispose());

  // Entry orders: the file list is ordered, because the first importer wins downstream.
  const FIXTURES: Record<string, string[]> = {
    'main, then other': ['src/main.ts', 'src/other.ts'],
    'other, then main': ['src/other.ts', 'src/main.ts'],
  };

  // The file list in merge order, and every file's edges in the order imports() answers them.
  function graphOf(entries: string[]) {
    const rel = relativeTo(root);
    const workspace = sheriffImports(
      getProjectData,
      root,
      entries.map(e => path.join(root, e))
    );
    const files = workspace.files.map(({ file }) => file);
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
