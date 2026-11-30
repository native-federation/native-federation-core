// Goldens of the discovery seams v5 moves behind ModuleNavigator: what each seam answers over a curated
// set of fixture trees, as canonical JSON with posix paths relative to the fixture root. The v5
// provider is checked against these files; a diff is reviewed like the public-api snapshot.
//
// Fixtures are copies of existing spec rows (named after them), kept here so those specs stay
// untouched:
// - aliases: the "resolves paths the way TypeScript does" rows of mapped-paths.spec.ts.
// - package edges: the trees of get-external-imports.spec.ts.
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { readAliases } from './mapped-paths.js';
import { parseImports } from './get-external-imports.js';
import { resolveModuleFile } from '../utils/module-file.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { ImportEdge } from './discovery/provider-shapes.js';

const GOLDENS = './__test-helpers__/discovery-goldens';

const relativeTo = (root: string) => (p: string) =>
  path.relative(root, p).split(path.sep).join('/');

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

describe('alias golden', () => {
  const ROOT = path.resolve('/ws');
  const TSCONFIG = path.join(ROOT, 'tsconfig.json');
  const rel = relativeTo(ROOT);

  const writeTsConfig = (paths: Record<string, string[]>) =>
    createMemoryIo().setFile(TSCONFIG, JSON.stringify({ compilerOptions: { paths } }));

  const FIXTURES: Record<string, { io: MemoryIo; tsConfig: string }> = {
    'follows extends to a parent tsconfig and resolves against the file defining paths': {
      io: createMemoryIo()
        .setFile(
          path.join(ROOT, 'tsconfig.base.json'),
          JSON.stringify({ compilerOptions: { paths: { '@org/ui': ['libs/ui/index.ts'] } } })
        )
        .setFile(
          path.join(ROOT, 'apps/shell/tsconfig.federation.json'),
          JSON.stringify({ extends: '../../tsconfig.base.json', include: ['src/**/*.d.ts'] })
        ),
      tsConfig: path.join(ROOT, 'apps/shell/tsconfig.federation.json'),
    },
    'lets a child override the paths it inherits': {
      io: createMemoryIo()
        .setFile(
          path.join(ROOT, 'tsconfig.json'),
          JSON.stringify({ compilerOptions: { paths: { '@org/ui': ['libs/ui/index.ts'] } } })
        )
        .setFile(
          path.join(ROOT, 'apps/shell/tsconfig.app.json'),
          JSON.stringify({
            extends: '../../tsconfig.json',
            compilerOptions: { paths: { '@shell/data': ['src/data/index.ts'] } },
          })
        ),
      tsConfig: path.join(ROOT, 'apps/shell/tsconfig.app.json'),
    },
    'follows extends into a package': {
      io: createMemoryIo()
        .setFile(path.join(ROOT, 'package.json'), '{}')
        .setFile(
          path.join(ROOT, 'node_modules/@org/tsconfig/package.json'),
          JSON.stringify({ name: '@org/tsconfig', version: '1.0.0' })
        )
        .setFile(
          path.join(ROOT, 'node_modules/@org/tsconfig/tsconfig.json'),
          JSON.stringify({
            compilerOptions: { baseUrl: '../../..', paths: { '@org/ui': ['libs/ui/index.ts'] } },
          })
        )
        .setFile(TSCONFIG, JSON.stringify({ extends: '@org/tsconfig/tsconfig.json' })),
      tsConfig: TSCONFIG,
    },
    'resolves targets against baseUrl': {
      io: createMemoryIo().setFile(
        TSCONFIG,
        JSON.stringify({ compilerOptions: { baseUrl: 'src', paths: { '@a': ['a/index.ts'] } } })
      ),
      tsConfig: TSCONFIG,
    },
    'throws when a relative extends target does not exist': {
      io: createMemoryIo().setFile(
        TSCONFIG,
        JSON.stringify({ extends: './tsconfig.bse.json', compilerOptions: {} })
      ),
      tsConfig: TSCONFIG,
    },
    'throws when an extended package is not installed': {
      io: createMemoryIo()
        .setFile(path.join(ROOT, 'package.json'), '{}')
        .setFile(TSCONFIG, JSON.stringify({ extends: '@org/tsconfig/tsconfig.json' })),
      tsConfig: TSCONFIG,
    },
    // The key stays in the map: unselected keys are still checked against declarations.
    'skips a key with an empty target list': {
      io: writeTsConfig({ '@empty': [], '@a': ['a/index.ts'] }),
      tsConfig: TSCONFIG,
    },
    'does not throw on option diagnostics': {
      io: createMemoryIo().setFile(
        TSCONFIG,
        JSON.stringify({ compilerOptions: { notAnOption: true, paths: { '@a': ['a/index.ts'] } } })
      ),
      tsConfig: TSCONFIG,
    },
    // Not a mapped-paths.spec.ts row: every target is recorded, not only the first one. Nothing
    // in 4.x reads past [0] (getRawMappedPathsCore); this pins the full map for the v5 navigator.
    'keeps every target of a pattern': {
      io: writeTsConfig({ '@a': ['a/first.ts', 'a/second.ts'], '@w/*': ['libs/*/src'] }),
      tsConfig: TSCONFIG,
    },
    // An absolute map cannot tell '' from the base folder, so the target is dropped.
    'drops an empty target': {
      io: writeTsConfig({ '@x': ['', 'x/index.ts'], '@lone': [''] }),
      tsConfig: TSCONFIG,
    },
  };

  // Only the head of a failure is recorded: the diagnostic text after it is TypeScript's.
  function aliasesOf({ io, tsConfig }: { io: MemoryIo; tsConfig: string }): unknown {
    try {
      const aliases = readAliases(io, tsConfig);
      return Object.fromEntries(
        Object.entries(aliases).map(([k, targets]) => [k, targets.map(rel)])
      );
    } catch (e) {
      const message = (e as Error).message;
      return { error: message.slice(0, message.indexOf(': ')).replace(tsConfig, rel(tsConfig)) };
    }
  }

  it('reads every pattern with all of its targets', async () => {
    const golden = Object.fromEntries(
      Object.entries(FIXTURES).map(([name, fixture]) => [name, aliasesOf(fixture)])
    );
    await expect(canonical(golden)).toMatchFileSnapshot(`${GOLDENS}/aliases.json`);
  });
});

describe('package-edge golden', () => {
  const ROOT = path.resolve('/proj');
  const f = (p: string) => path.join(ROOT, p);
  const rel = relativeTo(ROOT);

  const FIXTURES: Record<string, { io: MemoryIo; entry: string }> = {
    'collects bare external specifiers from import and export declarations': {
      io: createMemoryIo().setFile(
        f('entry.ts'),
        `import { a } from 'react';
         export { b } from '@angular/core';`
      ),
      entry: 'entry.ts',
    },
    'keeps a relative import that resolves to nothing': {
      io: createMemoryIo().setFile(f('entry.ts'), `import './missing'; import 'dep';`),
      entry: 'entry.ts',
    },
    'detects CommonJS require() specifiers': {
      io: createMemoryIo().setFile(f('entry.ts'), `const x = require('lodash');`),
      entry: 'entry.ts',
    },
    'detects dynamic import() specifiers': {
      io: createMemoryIo().setFile(
        f('entry.ts'),
        `const load = () => import('@angular/animations/browser');
         const tpl = () => import(\`lazy-dep\`);`
      ),
      entry: 'entry.ts',
    },
    'follows relative dynamic imports': {
      io: createMemoryIo()
        .setFile(f('entry.ts'), `const m = () => import('./lazy');`)
        .setFile(f('lazy.ts'), `import 'lazy-external';`),
      entry: 'entry.ts',
    },
    'ignores dynamic imports with a computed specifier': {
      io: createMemoryIo().setFile(
        f('entry.ts'),
        'const load = (name) => import(name); const t = (n) => import(`pkg/${n}`);'
      ),
      entry: 'entry.ts',
    },
    'follows relative imports and does not treat them as external': {
      io: createMemoryIo()
        .setFile(f('entry.ts'), `import './local';`)
        .setFile(f('local.ts'), `import 'external-dep';`),
      entry: 'entry.ts',
    },
    'resolves a relative import to a directory index file': {
      io: createMemoryIo()
        .setFile(f('entry.ts'), `import './feature';`)
        .setFile(f('feature/index.ts'), `import 'feat-dep';`),
      entry: 'entry.ts',
    },
    'does not revisit files (handles cycles)': {
      io: createMemoryIo()
        .setFile(f('a.ts'), `import './b'; import 'dep-a';`)
        .setFile(f('b.ts'), `import './a'; import 'dep-b';`),
      entry: 'a.ts',
    },
    'returns nothing when the entry file does not exist': {
      io: createMemoryIo(),
      entry: 'missing.ts',
    },
  };

  // Every file reachable from the entry -> its edges, in the order the file declares them.
  function edgesOf({ io, entry }: { io: MemoryIo; entry: string }): Record<string, ImportEdge[]> {
    const graph: Record<string, ImportEdge[]> = {};
    const queue = [f(entry)];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const file = resolveModuleFile(io, next);
      if (!file || rel(file) in graph) continue;
      const edges = parseImports(io, file);
      graph[rel(file)] = edges.map(e => ({ ...e, file: e.file && rel(e.file) }));
      for (const edge of edges) if (edge.file) queue.push(edge.file);
    }
    return graph;
  }

  it('parses each reachable package file into import edges', async () => {
    const golden = Object.fromEntries(
      Object.entries(FIXTURES).map(([name, fixture]) => [name, edgesOf(fixture)])
    );
    await expect(canonical(golden)).toMatchFileSnapshot(`${GOLDENS}/package-edges.json`);
  });
});
