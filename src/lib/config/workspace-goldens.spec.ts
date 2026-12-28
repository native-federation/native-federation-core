// The workspace-graph golden: what sheriff answered over SHERIFF_WORKSPACE, frozen as canonical JSON
// with posix paths relative to the workspace root. Sheriff did the workspace scan in 4.x. The
// navigator is held to it as per-file edge sets: sheriff grouped resolved imports before packages
// and dropped require(), asset imports and `/// <reference>` directives, so those differences are
// named below and any other one fails. The walk is held to its file order.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeSheriffWorkspace } from './__test-helpers__/sheriff-workspace.js';
import { relativeTo } from './__test-helpers__/goldens.js';
import { walkImports } from './discovery/walk-imports.js';
import { diskReader } from '../typescript/file-reader.js';
import { createTypescriptNavigator } from '../typescript/navigator.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import type { ImportEdge, ModuleNavigator } from '../domain/core/providers.contract.js';
import { fileURLToPath } from 'url';

type Edge = Omit<ImportEdge, 'kind'>;
type Golden = Record<
  'main, then other' | 'other, then main',
  { files: string[]; imports: Record<string, Edge[]> }
>;

const golden = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL('./__test-helpers__/discovery-goldens/workspace-graph.json', import.meta.url)
    ),
    'utf-8'
  )
) as Golden;

describe('workspace-graph golden', () => {
  let root: string;
  let dispose: () => void;
  let navigator: ModuleNavigator;

  beforeAll(() => {
    ({ root, dispose } = writeSheriffWorkspace(fs, os.tmpdir(), 'nf-workspace-golden-'));
    navigator = createTypescriptNavigator(diskReader, {
      workspaceRoot: root,
      aliasSource: path.join(root, 'tsconfig.json'),
      tsConfig: null,
    });
  });

  afterAll(() => dispose());

  const ENTRIES: Record<keyof Golden, string[]> = {
    'main, then other': ['src/main.ts', 'src/other.ts'],
    'other, then main': ['src/other.ts', 'src/main.ts'],
  };

  const key = (e: Edge) => `${e.specifier} -> ${e.file}`;

  // sheriff followed `import type { Kit } from '@org/kit'`; the walk follows value edges only (D39).
  const TYPE_ONLY = ['libs/kit/index.ts', 'libs/kit/sub/index.ts'];

  it.each(Object.keys(ENTRIES) as (keyof Golden)[])(
    'walks the files in sheriff’s order, but those only a type edge reaches: %s',
    name => {
      const rel = relativeTo(root);
      const walked = walkImports(
        nodeIo,
        navigator,
        ENTRIES[name].map(entry => path.join(root, entry)),
        { aliases: navigator.aliases() }
      );
      expect([...walked.keys()].map(rel)).toEqual(
        golden[name].files.filter(file => !TYPE_ONLY.includes(file))
      );
    }
  );

  it('reports sheriff’s edges per file, plus require(), asset and directive edges', () => {
    const rel = relativeTo(root);
    const scope = { aliases: navigator.aliases() };
    const missing: string[] = [];
    const extra: string[] = [];
    for (const [file, edges] of Object.entries(golden['main, then other'].imports)) {
      const actual = navigator
        .imports(path.join(root, file), scope)
        .map(e => ({ ...e, file: e.file && rel(e.file) }));
      const actualKeys = new Set(actual.map(key));
      const goldenKeys = new Set(edges.map(key));
      for (const e of edges) if (!actualKeys.has(key(e))) missing.push(`${file}: ${key(e)}`);
      for (const e of actual)
        if (!goldenKeys.has(key(e))) extra.push(`${file}: ${e.kind} ${key(e)}`);
    }

    expect(missing).toEqual([]);
    expect(extra).toEqual([
      'libs/kit/index.ts: asset pkg-a/config.json -> null',
      'libs/ui/index.ts: asset @org/kit/theme.json -> null',
      'libs/ui/index.ts: asset pkg-a/config.json -> null',
      'src/main.ts: asset pkg-a/styles.css -> null',
      'src/main.ts: value cjs-pkg -> null',
      'src/other.ts: type node -> null',
    ]);
  });
});
