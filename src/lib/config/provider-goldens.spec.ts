// Goldens of the discovery seams v5 moves behind ModuleNavigator and ModuleAnalysis: what each seam
// answers over a curated set of fixture trees, as canonical JSON with posix paths relative to the
// fixture root. The ./typescript providers are checked against these files, read as input; a change
// to one is edited by hand and reviewed like the public-api snapshot.
//
// A binding id is opaque: equal means the same binding, and only within one session. The golden
// shows ids as per-fixture ordinals (b1, b2, ...) numbered in file, surface and name order, so it
// records which names share a binding and not how a TypeScript version spells the id.
//
// Fixtures are copies of existing spec rows (named after them), kept here so those specs stay
// untouched:
// - aliases: the "resolves paths the way TypeScript does" rows of mapped-paths.spec.ts.
// - package edges: the trees of get-external-imports.spec.ts (discovery/walk-imports.spec.ts since
//   contract/03 PR b2).
// - analysis: the mappingExportNames rows of mapping-imports.spec.ts (src/lib/typescript/
//   analysis.spec.ts since contract/03 PR b2), plus the cases where a string binding id could merge
//   or split what compiler symbol identity keeps apart.
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { createTypescriptNavigator } from '../typescript/navigator.js';
import { createTypescriptAnalysis } from '../typescript/analysis.js';
import { walkImports } from './discovery/walk-imports.js';
import { resolveModuleFile } from '../utils/module-file.js';
import { createMemoryIo, type MemoryIo } from '../utils/io/__test-helpers__/memory-io.js';
import type { AnalysisSession, BindingId, ImportEdge } from '../domain/core/providers.contract.js';
import { canonical, GOLDENS, relativeTo } from './__test-helpers__/goldens.js';

// Input, not a snapshot: the providers are held to the 4.x answers, and `-u` never rewrites them.
const readGolden = (name: string): unknown =>
  JSON.parse(
    fs.readFileSync(fileURLToPath(new URL(`${GOLDENS}/${name}`, import.meta.url)), 'utf-8')
  );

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
    // Recorded before contract/03 PR b2 moved the reader out of core: mapped-paths.spec.ts rows
    // the golden lacked.
    'reads no aliases from a tsconfig without paths': {
      io: createMemoryIo().setFile(TSCONFIG, JSON.stringify({ compilerOptions: {} })),
      tsConfig: TSCONFIG,
    },
    'throws on a tsconfig that is not JSONC': {
      io: createMemoryIo().setFile(TSCONFIG, '{ "compilerOptions": '),
      tsConfig: TSCONFIG,
    },
    'reads JSONC, with comments and trailing commas': {
      io: createMemoryIo().setFile(
        TSCONFIG,
        `{
          // a comment
          "compilerOptions": { "paths": { "@a": ["a/index.ts",], }, },
        }`
      ),
      tsConfig: TSCONFIG,
    },
    'drops a target that is not a string': {
      io: createMemoryIo().setFile(
        TSCONFIG,
        JSON.stringify({ compilerOptions: { paths: { '@a': [42, 'a/index.ts'] } } })
      ),
      tsConfig: TSCONFIG,
    },
  };

  // Only the head of a failure is recorded: the diagnostic text after it is TypeScript's.
  function aliasesOf({ io, tsConfig }: { io: MemoryIo; tsConfig: string }): unknown {
    try {
      const aliases = createTypescriptNavigator(io, {
        workspaceRoot: ROOT,
        aliasSource: tsConfig,
        tsConfig: null,
      }).aliases();
      return Object.fromEntries(
        Object.entries(aliases).map(([k, targets]) => [k, targets.map(rel)])
      );
    } catch (e) {
      const message = (e as Error).message;
      return { error: message.slice(0, message.indexOf(': ')).replace(tsConfig, rel(tsConfig)) };
    }
  }

  it('reads every pattern with all of its targets', () => {
    const golden = Object.fromEntries(
      Object.entries(FIXTURES).map(([name, fixture]) => [name, aliasesOf(fixture)])
    );
    expect(JSON.parse(canonical(golden))).toEqual(readGolden('aliases.json'));
  });
});

type Edge = Omit<ImportEdge, 'kind'>;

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
    // A built package ships declarations beside its scripts; the edge names the script.
    'follows a script, not the declaration file beside it': {
      io: createMemoryIo()
        .setFile(f('entry.js'), `export * from './lib.js'; import './util';`)
        .setFile(f('lib.js'), `import 'lib-dep';`)
        .setFile(f('lib.d.ts'), `export declare const x: number;`)
        .setFile(f('util.js'), `import 'util-dep';`)
        .setFile(f('util.d.ts'), `export {};`),
      entry: 'entry.js',
    },
  };

  // Every file reachable from the entry -> its edges, in the order the file declares them. The
  // golden predates edge kinds, so they are left out.
  function edgesOf({ io, entry }: { io: MemoryIo; entry: string }): Record<string, Edge[]> {
    const navigator = createTypescriptNavigator(io, {
      workspaceRoot: ROOT,
      aliasSource: null,
      tsConfig: null,
    });
    const graph: Record<string, Edge[]> = {};
    const queue = [f(entry)];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const file = resolveModuleFile(io, next);
      if (!file || rel(file) in graph) continue;
      const edges = navigator
        .imports(file, { aliases: {} })
        .map(({ specifier, file }) => ({ specifier, file }));
      graph[rel(file)] = edges.map(e => ({ ...e, file: e.file && rel(e.file) }));
      for (const edge of edges) if (edge.file) queue.push(edge.file);
    }
    return graph;
  }

  it('parses each reachable package file into import edges', () => {
    const golden = Object.fromEntries(
      Object.entries(FIXTURES).map(([name, fixture]) => [name, edgesOf(fixture)])
    );
    expect(JSON.parse(canonical(golden))).toEqual(readGolden('package-edges.json'));
  });
});

describe('analysis golden', () => {
  const ROOT = path.resolve('/lib');
  const f = (p: string) => path.join(ROOT, p);

  interface Fixture {
    files: Record<string, string>;
    roots: string[];
    aliases?: Record<string, string[]>;
  }

  const FIXTURES: Record<string, Fixture> = {
    'collects value declarations carrying an export modifier': {
      files: {
        'a.ts': `export class A {}
                 export function b() {}
                 export const c = 1;
                 export enum D {}
                 class Hidden {}`,
      },
      roots: ['a.ts'],
    },
    'skips types, which are erased and would resolve to undefined after a rewrite': {
      files: {
        'a.ts': `export interface Props {}
                 export type Alias = string;
                 export type { Gone } from './other';
                 export { type AlsoGone, Kept } from './other';`,
        'other.ts': `export class Kept {} export class AlsoGone {}`,
      },
      roots: ['a.ts'],
    },
    'follows `export * from` transitively': {
      files: {
        'index.ts': `export * from './mod';`,
        'mod.ts': `export * from './leaf'; export class Mod {}`,
        'leaf.ts': `export class Leaf {}`,
      },
      roots: ['index.ts'],
    },
    'records the local name of a renaming re-export, not the original': {
      files: {
        'index.ts': `export { Badge as PublicBadge } from './badge';`,
        'badge.ts': `export class Badge {}`,
      },
      roots: ['index.ts'],
    },
    'names a namespace re-export once and does not inline its contents': {
      files: {
        'index.ts': `export * as utils from './utils';`,
        'utils.ts': `export const helper = 1;`,
      },
      roots: ['index.ts'],
    },
    'reports a default export under the name a namespace access would use': {
      files: { 'a.ts': `export default class A {}` },
      roots: ['a.ts'],
    },
    'reports `export default` applied to an expression rather than a declaration': {
      files: { 'a.ts': `const a = 1; export default a;` },
      roots: ['a.ts'],
    },
    'does not carry a default export through `export *`': {
      files: {
        'index.ts': `export * from './badge';`,
        'badge.ts': `export default class Badge {}`,
      },
      roots: ['index.ts'],
    },
    'names every binding of a destructured export': {
      files: {
        'a.ts': `export const { a, b: renamed } = obj;
                 export const [c] = arr;`,
      },
      roots: ['a.ts'],
    },
    'names an `export import` alias': {
      files: {
        'a.ts': `import * as ns from './ns';
                 export import Alias = ns.Thing;`,
      },
      roots: ['a.ts'],
    },
    'resolves a re-export to a sibling file before a directory index of the same name': {
      files: {
        'index.ts': `export * from './thing';`,
        'thing.js': `export class FromFile {}`,
        'thing/index.ts': `export class FromDir {}`,
      },
      roots: ['index.ts'],
    },
    'resolves a re-export to a directory index file': {
      files: {
        'index.ts': `export * from './feature';`,
        'feature/index.ts': `export class Feature {}`,
      },
      roots: ['index.ts'],
    },
    'under-reports rather than guessing at a bare re-export': {
      files: {
        'index.ts': `export * from '@angular/core';
                     export class Own {}`,
      },
      roots: ['index.ts'],
    },
    'terminates on a re-export cycle': {
      files: {
        'a.ts': `export * from './b'; export class A {}`,
        'b.ts': `export * from './a'; export class B {}`,
      },
      roots: ['a.ts'],
    },
    'drops a name two star re-exports disagree on': {
      files: {
        'index.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export class Dup {} export class OnlyA {}`,
        'b.ts': `export class Dup {} export class OnlyB {}`,
      },
      roots: ['index.ts'],
    },
    'keeps a name two star re-exports agree on': {
      files: {
        'index.ts': `export * from './a'; export * from './b';`,
        'a.ts': `export * from './shared';`,
        'b.ts': `export * from './shared';`,
        'shared.ts': `export class Shared {}`,
      },
      roots: ['index.ts'],
    },
    'returns nothing for a file that cannot be read': {
      files: {},
      roots: ['missing.ts'],
    },

    // Not mapping-imports.spec.ts rows from here on.
    'a renamed re-export renamed back carries the original binding': {
      files: {
        'index.ts': `export * from './mid'; export { Renamed as Badge } from './mid';`,
        'mid.ts': `export { Badge as Renamed } from './badge';`,
        'badge.ts': `export class Badge {}`,
      },
      roots: ['index.ts'],
    },
    'a default export re-exported by name and under another name': {
      files: {
        'index.ts': `export { default } from './d'; export { default as D } from './d';`,
        'd.ts': `export default class D {}`,
        'anon.ts': `export default class {}`,
        'expr.ts': `export default 1 + 1;`,
        'ns.ts': `import * as m from './anon'; export default m;`,
      },
      roots: ['index.ts', 'anon.ts', 'expr.ts', 'ns.ts'],
    },
    'merged declarations are one binding': {
      files: {
        'index.ts': `export * from './merged';`,
        'merged.ts': `function f() {}
                      namespace f { export const y = 1; }
                      export { f };
                      export class C {}
                      export interface C { extra: number }
                      export enum E { A }
                      export enum E { B = 1 }`,
      },
      roots: ['index.ts'],
    },
    // Same file, same name, different bindings: the id carries the namespace or enum.
    'a namespace or enum member is not the top-level binding of the same name': {
      files: {
        'index.ts': `import { N, K } from './t';
                     export import X = N.X;
                     export import A = K.A;`,
        't.ts': `export class X {}
                 export namespace N { export class X {} }
                 export const A = 1;
                 export enum K { A }`,
      },
      roots: ['index.ts', 't.ts'],
    },
    // Every unresolved alias lands on the compiler's one `unknown` symbol, so all of them agree.
    'an unresolved alias': {
      files: {
        'index.ts': `export { Missing } from './a'; export * from './b';`,
        'a.ts': `import { Missing } from './nope'; export { Missing };`,
        'b.ts': `import { Missing as Other } from './gone'; export { Other };`,
        'c.ts': `import * as ns from './nope'; export import Z = ns.Missing;`,
        'd.ts': `import { Missing } from './elsewhere'; export { Missing };`,
      },
      roots: ['index.ts', 'c.ts', 'd.ts'],
    },
    'a star clash shadowed by an explicit export': {
      files: {
        'index.ts': `export * from './a'; export * from './b'; export { Dup } from './a';`,
        'a.ts': `export class Dup {}`,
        'b.ts': `export class Dup {}`,
      },
      roots: ['index.ts'],
    },
    'a named re-export cycle': {
      files: {
        'a.ts': `export { X } from './b'; export class A {}`,
        'b.ts': `export { X } from './a';`,
      },
      roots: ['a.ts'],
    },
    'export =': {
      files: {
        'index.ts': `import E1 = require('./eq1');
                     import G = require('./eq2');
                     export { E1, G };
                     export * from './eq1';`,
        'eq1.ts': `class E1 {} export = E1;`,
        'eq2.ts': `function g() {} namespace g { export const v = 1; } export = g;`,
        'eq3.ts': `class E3 {} export = E3;`,
      },
      roots: ['index.ts', 'eq3.ts'],
    },
    "D31: `export * from '<pkg>'` declines though the package's .d.ts is installed": {
      files: {
        'index.ts': `export * from 'pkg'; export { P as Q } from 'pkg';`,
        'node_modules/pkg/package.json': JSON.stringify({ name: 'pkg', types: 'index.d.ts' }),
        'node_modules/pkg/index.d.ts': `export declare class P {}
                                        export declare function g(): void;
                                        export declare namespace g { const z: number; }
                                        export interface OnlyType {}`,
      },
      roots: ['index.ts'],
    },
    'a sibling mapping re-exported through its published alias': {
      files: {
        'ui/index.ts': `export * from '@org/core'; export class Ui {}`,
        'core/index.ts': `export class Core {}`,
        'other/index.ts': `export * from '@org/unmapped';`,
      },
      roots: ['ui/index.ts', 'core/index.ts', 'other/index.ts'],
      aliases: { '@org/core': ['core/index.ts'] },
    },
    'a file that cannot be parsed, or star-exports a CommonJS file': {
      files: {
        'broken.ts': `export class Own {} @@@ !!! export class Hidden {}`,
        're.ts': `export * from './legacy.js'; export class Own {}`,
        'legacy.js': `module.exports.helper = function () {};`,
      },
      roots: ['broken.ts', 're.ts'],
    },
    // The rest pair two bindings with the same declaring file and name: only numbering the second
    // id keeps them apart.
    'a class static under `export =` and a top-level binding of the same name': {
      files: {
        'index.ts': `export * from './t'; export * as more from './tgt'; export * as eqns from './eq';`,
        't.ts': `export const X = 1; export class C { static X = 2; }`,
        'eq.ts': `import { C } from './t'; export = C;`,
        'tgt.ts': `export { X } from './eq';`,
      },
      roots: ['index.ts'],
    },
    'a function expando under `export =` and a top-level binding of the same name': {
      files: {
        'index.ts': `export * from './a'; import './x';`,
        'a.ts': `export function f() {} f.helper = 1; export const helper = 2;`,
        'x.ts': `import { f } from './a'; export = f;`,
      },
      roots: ['index.ts'],
    },
    'two instantiations of one generic property': {
      files: {
        'index.ts': `import './x'; export { value } from './b';`,
        'box.d.ts': `export interface Box<T> { value: T }`,
        'a.d.ts': `import type { Box } from './box'; declare const a: Box<number>; export = a;`,
        'b.d.ts': `import type { Box } from './box'; declare const b: Box<string>; export = b;`,
        'x.ts': `export { value } from './a';`,
      },
      roots: ['index.ts'],
    },
    "an ambient module 'foo' and a namespace foo in one file": {
      files: {
        'index.ts': `/// <reference path="./t.d.ts" />
                     import './x';
                     export import c = foo.c;`,
        't.d.ts': `declare module 'foo' { export const c: number; }
                   declare namespace foo { const c: string; }`,
        'x.ts': `/// <reference path="./t.d.ts" />
                 export { c } from 'foo';`,
      },
      roots: ['index.ts'],
    },
  };

  // Per file: both surfaces as name -> binding id, its import edges, and whether the roots reach
  // it (core's walk over those edges). `carries` is the rewrite test of
  // createMappingImportResolverCore: per entry, per target, the names of the target's complete
  // surface that the entry's surface binds to the same binding. Pairs that share no name are left
  // out.
  //
  // `open` starts a session on the fixture's one provider instance, `answers` asks it everything.
  function fixtureOf({ files, roots, aliases = {} }: Fixture) {
    const io = createMemoryIo();
    for (const [file, text] of Object.entries(files)) io.setFile(f(file), text);
    const scope = {
      aliases: Object.fromEntries(
        Object.entries(aliases).map(([k, targets]) => [k, targets.map(f)])
      ),
    };
    const navigator = createTypescriptNavigator(io, {
      workspaceRoot: ROOT,
      aliasSource: null,
      tsConfig: null,
    });
    const analysis = createTypescriptAnalysis(io);
    const open = () =>
      analysis.session(roots.map(f), (specifier, fromFile) =>
        navigator.resolve(specifier, fromFile, scope)
      );

    const answers = (session: AnalysisSession): unknown => {
      const reached = new Set(walkImports(io, navigator, roots.map(f), scope).keys());
      const rel = relativeTo(ROOT);
      const ordinals = new Map<BindingId, string>();
      const ordinal = (id: BindingId) => {
        if (!ordinals.has(id)) ordinals.set(id, `b${ordinals.size + 1}`);
        return ordinals.get(id)!;
      };
      const show = (surface: ReadonlyMap<string, BindingId> | null) =>
        surface &&
        Object.fromEntries(
          [...surface]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([name, id]) => [name, ordinal(id)])
        );

      const asked = [...new Set([...roots, ...Object.keys(files)])]
        .filter(file => !file.endsWith('.json'))
        .sort();
      const surfaces = asked.map(file => ({
        file,
        complete: session.exports(f(file), { complete: true }),
        partial: session.exports(f(file), { complete: false }),
      }));

      const carries: Record<string, Record<string, string[]>> = {};
      for (const entry of surfaces) {
        for (const target of surfaces) {
          if (entry === target || !entry.partial || !target.complete) continue;
          const shared = [...target.complete]
            .filter(([name, binding]) => entry.partial!.get(name) === binding)
            .map(([name]) => name)
            .sort();
          if (shared.length > 0) (carries[entry.file] ??= {})[target.file] = shared;
        }
      }

      return {
        exports: Object.fromEntries(
          surfaces.map(({ file, complete, partial }) => [
            file,
            {
              complete: show(complete),
              partial: show(partial),
              imports: navigator
                .imports(f(file), scope)
                .map(e => ({ ...e, file: e.file && rel(e.file) })),
              reaches: reached.has(f(file)),
            },
          ])
        ),
        carries,
      };
    };
    return { open, answers };
  }

  const analysisOf = (fixture: Fixture): unknown => {
    const { open, answers } = fixtureOf(fixture);
    return answers(open());
  };

  it('answers each file with its export surfaces keyed by binding', () => {
    const golden = Object.fromEntries(
      Object.entries(FIXTURES).map(([name, fixture]) => [name, analysisOf(fixture)])
    );
    expect(JSON.parse(canonical(golden))).toEqual(readGolden('analysis.json'));
  });

  // One provider instance shares its parsed files across sessions, and two can be alive at once
  // (two resolvers over one provider). The first session builds its program on one question, the
  // second builds its own on the files the first parsed and bound and answers everything, then the
  // first answers the rest: both must give the golden answers.
  it.each(Object.entries(FIXTURES))(
    '%s: the same answers from a second session while the first is open',
    (name, fixture) => {
      const { open, answers } = fixtureOf(fixture);
      const golden = (readGolden('analysis.json') as Record<string, unknown>)[name];

      const first = open();
      first.exports(f(fixture.roots[0]!), { complete: true });

      expect(JSON.parse(canonical(answers(open())))).toEqual(golden);
      expect(JSON.parse(canonical(answers(first)))).toEqual(golden);
    }
  );
});
