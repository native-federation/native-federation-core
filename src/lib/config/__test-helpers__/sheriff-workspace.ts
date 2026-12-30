// The workspace the walk of 4.x was recorded on with sheriff, as path -> content. A spec writes it
// to a temporary folder and reads it through an analyzer on the real disk.
//
// - src/main.ts and src/other.ts are the two entries; both reach src/shared.ts, and libs/kit by
//   type only.
// - libs/ui and libs/kit are mappings; libs/kit/sub is one too, which kit imports both relatively
//   and by its specifier (the core#135 spelling).
// - The .json/.css subpaths are asset edges; sheriff dropped them, and 4.x read them back from the
//   source of files inside a mapping only.
// - src/other.ts opens with a `/// <reference types>` directive, which sheriff never read (D32).
import * as path from 'path';

// The node fs calls a spec passes in: the layer rule keeps fs out of files that are not specs.
export interface WorkspaceFs {
  mkdtempSync(prefix: string): string;
  realpathSync(p: string): string;
  mkdirSync(p: string, options: { recursive: true }): unknown;
  writeFileSync(p: string, data: string): void;
  rmSync(p: string, options: { recursive: true; force: true }): void;
}

export function writeSheriffWorkspace(
  fs: WorkspaceFs,
  tmpDir: string,
  prefix: string
): { root: string; dispose(): void } {
  // Realpath'd: sheriff and core both compare resolved paths against this root.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, prefix)));
  for (const [file, content] of Object.entries(SHERIFF_WORKSPACE)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return { root, dispose: () => fs.rmSync(root, { recursive: true, force: true }) };
}

export const SHERIFF_WORKSPACE: Record<string, string> = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      baseUrl: '.',
      paths: {
        '@org/ui': ['libs/ui/index.ts'],
        '@org/kit': ['libs/kit/index.ts'],
        '@org/kit/sub': ['libs/kit/sub/index.ts'],
      },
    },
  }),
  'src/main.ts': [
    "import { button } from '@org/ui';",
    "import type { Kit } from '@org/kit';",
    "import { a } from 'pkg-a';",
    "import 'missing-pkg';",
    "import 'pkg-a/styles.css';",
    "import { helper } from './shared';",
    "const lazy = () => import('./lazy');",
    "const cjs = require('cjs-pkg');",
    'export const main = [button, a, helper, lazy, cjs] as unknown as Kit;',
  ].join('\n'),
  'src/lazy.ts': "import 'lazy-pkg';\nexport const lazy = 1;",
  'src/other.ts': [
    '/// <reference types="node" />',
    "import type { Kit } from '@org/kit';",
    "import { helper } from './shared';",
    "import 'other-pkg';",
    'export const other: Kit = { helper };',
  ].join('\n'),
  'src/shared.ts': "import 'shared-pkg';\nexport const helper = 1;",
  'libs/ui/index.ts': [
    "import theme from '@org/kit/theme.json';",
    "import 'pkg-a/config.json';",
    'export const button = theme;',
  ].join('\n'),
  'libs/kit/index.ts': [
    "import 'pkg-a/config.json';",
    "export * from './sub';",
    "export * from '@org/kit/sub';",
    'export type Kit = object;',
  ].join('\n'),
  'libs/kit/theme.json': '{}',
  'libs/kit/sub/index.ts': 'export const sub = 1;',
  'node_modules/pkg-a/package.json': JSON.stringify({
    name: 'pkg-a',
    version: '1.0.0',
    main: 'index.js',
    types: 'index.d.ts',
  }),
  'node_modules/pkg-a/styles.css': '',
  'node_modules/pkg-a/config.json': '{}',
  'node_modules/pkg-a/index.js': 'export const a = 1;',
  'node_modules/pkg-a/index.d.ts': 'export declare const a: number;',
};
