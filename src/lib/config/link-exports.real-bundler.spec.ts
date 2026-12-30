import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { build, type BuildFailure, type Plugin } from 'esbuild';
import { carries, linked, type Files } from './__test-helpers__/linked-files.js';

// Random graphs, held to what a bundle of them holds. A rewrite core allows must hand over the same
// values; `LINK_SEEDS=1,2,3` replays or widens.
const NAMES = ['P', 'Q', 'R', 'default'] as const;
const FILES = ['a', 'b', 'c', 'd', 'e', 'f'];
const GRAPHS = 400;

// A bundle has none of these, so its copy of the file goes without.
const TYPE = '// type';
const typeLine = (target: string, n: number) =>
  n % 2 ? `export { T } from '${target}'; ${TYPE}` : `export interface T {} ${TYPE}`;
const withoutTypes = (text: string) =>
  text
    .split('\n')
    .filter(line => !line.endsWith(TYPE))
    .join('\n');

function randomGraph(random: (n: number) => number, cyclic: boolean, packages: boolean): Files {
  return Object.fromEntries(
    FILES.map((name, i) => {
      const target = () => {
        if (packages && random(5) === 0) return 'pkg';
        const later = FILES.slice(i + 1);
        const targets = cyclic || later.length === 0 ? FILES.filter(n => n !== name) : later;
        return './' + targets[random(targets.length)];
      };
      const free = new Set<string>(NAMES);
      const take = () => {
        const name = [...free][random(free.size)]!;
        free.delete(name);
        return name;
      };
      const isLeaf = !cyclic && i === FILES.length - 1;
      const lines = Array.from({ length: 1 + random(4) }, (_, n) => {
        const from = target();
        const imported = from === 'pkg' ? 'X' : NAMES[random(NAMES.length)]!;
        // In a circle an `export default x` can run before x is set, so 8 is for graphs without one.
        switch (isLeaf ? 0 : random(cyclic ? 8 : 9)) {
          case 0:
          case 1:
            return `const v${n} = { from: '${name}' }; export { v${n} as ${take()} };`;
          case 2:
          case 3:
          case 4:
            return `export * from '${from}';`;
          case 5:
            return `export { ${imported} as ${take()} } from '${from}';`;
          case 6:
            return `import { ${imported} as i${n} } from '${from}'; export { i${n} as ${take()} };`;
          case 8:
            if (!free.delete('default')) return '';
            return `import { ${imported} as i${n} } from '${from}'; export default i${n};`;
          default:
            return random(2) ? `export * as ${take()} from '${from}';` : typeLine(target(), n);
        }
      });
      return [name, lines.join('\n')];
    })
  );
}

/** The namespaces of every graph's files, from one bundle. */
async function bundled(graphs: readonly Files[]): Promise<Record<string, object>[]> {
  const plugin: Plugin = {
    name: 'graphs',
    setup(b) {
      b.onResolve({ filter: /.*/ }, ({ path: specifier, importer }) => ({
        path:
          specifier === 'pkg' ? 'pkg' : path.posix.join(path.posix.dirname(importer), specifier),
        namespace: 'graph',
      }));
      b.onLoad({ filter: /.*/, namespace: 'graph' }, ({ path: file }) => {
        const [graph, name] = file.split('/');
        const contents = file === 'pkg' ? PACKAGE : withoutTypes(graphs[Number(graph)]![name!]!);
        return { contents: contents || 'export {}', loader: 'js' };
      });
    },
  };
  const all = graphs.flatMap((_, g) => FILES.map(name => ({ g, name })));
  const contents =
    all.map(({ g, name }) => `import * as ${name}${g} from './${g}/${name}';`).join('\n') +
    `\nexport const graphs = [${graphs.map((_, g) => `{${FILES.map(n => `${n}: ${n}${g}`)}}`)}];`;
  const { outputFiles } = await build({
    stdin: { contents, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'cjs',
    logLevel: 'silent',
    logLimit: 0,
    plugins: [plugin],
  });
  const module = { exports: {} as { graphs: Record<string, object>[] } };
  new Function('module', outputFiles[0]!.text)(module);
  return module.exports.graphs;
}

/** Without the graphs that are no program: an import of nothing, of an ambiguous name or of itself. */
async function valid(graphs: readonly Files[]): Promise<Files[]> {
  const failed = await bundled(graphs).then(
    (): number[] => [],
    ({ errors }: BuildFailure) => errors.map(e => Number(/^graph:(\d+)/.exec(e.location!.file)![1]))
  );
  return graphs.filter((_, g) => !failed.includes(g));
}

// Each file has a T, or a re-export of it is a name that is not there.
const sources = (graph: Files): Files =>
  Object.fromEntries(
    Object.entries(graph).map(([name, text]) => [
      `${name}.ts`,
      text.includes(TYPE) ? text : `${text}\nexport interface T {}`,
    ])
  );

// Its own name only: the compiler rejects two stars that carry one name.
const PACKAGE = 'export const X = {};';

const seeds = (process.env['LINK_SEEDS'] ?? '1').split(',').map(Number);
describe.each(seeds)('linkExports against a bundle, seed %i', seed => {
  it.each([
    ['without cycles', false, false],
    ['with cycles', true, false],
    ['with a package it cannot read', false, true],
    ['with both', true, true],
  ])('allows no rewrite that changes a value: %s', async (_, cyclic, packages) => {
    let state = seed;
    const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const graphs = await valid(
      Array.from({ length: GRAPHS }, () => randomGraph(random, cyclic, packages))
    );
    const wrong: unknown[] = [];
    const count = { graphs: graphs.length, same: 0, missed: 0 };
    (await bundled(graphs)).forEach((namespaces, g) => {
      const surfaceOf = linked(sources(graphs[g]!));
      for (const deep of FILES) {
        for (const barrel of FILES.filter(name => name !== deep)) {
          const [target, entry] = [namespaces[deep], namespaces[barrel]] as Record<
            string,
            unknown
          >[];
          const names = Object.keys(target!);
          const same = names.every(n => n in entry! && entry![n] === target![n]);
          const allowed = carries(surfaceOf, `${barrel}.ts`, `${deep}.ts`);
          if (allowed && !same) wrong.push({ deep, barrel, graph: graphs[g] });
          if (same && names.length > 0) count.same++;
          if (same && names.length > 0 && !allowed) count.missed++;
        }
      }
    });
    expect(wrong).toEqual([]);
    if (!packages && !cyclic) expect(count.missed).toBe(0);
  });
});
