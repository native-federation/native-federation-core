import { expect } from 'vitest';
import type { FederationInfo, GraphFile } from '../../domain/core/federation-info.contract.js';
import { allImports } from '../../utils/bare-specifier.js';

// `chunks` against nf-graph.json by the rules of docs/contract.md. Core makes both from one import
// scan, so this does not check the scan.
export function expectChunks(
  { integrity, shared, exposes, chunkImports, chunks }: FederationInfo,
  graph: Record<string, GraphFile>
) {
  const published = new Set([
    ...shared.flatMap(s => Object.values(s.entries)),
    ...exposes.map(e => e.outFileName),
  ]);
  const filesIn = (specifiers: string[] = []) =>
    specifiers.flatMap(s => (s.startsWith('./') ? [s.slice(2)] : (chunkImports?.[s] ?? [])));
  const reach = (roots: string[], next: (file: string) => string[]) => {
    const reached = new Set(roots);
    for (const file of reached) next(file).forEach(dep => reached.add(dep));
    return reached;
  };
  const eagerOf = (entries: string[]) =>
    [...reach(entries, file => filesIn(graph[file]!.static))].filter(f => !published.has(f)).sort();
  const entriesOf = (names: string[]) =>
    shared.filter(s => names.includes(s.packageName)).flatMap(s => Object.values(s.entries));

  const { exposed, ...rows } = chunks ?? {};
  for (const { key, outFileName } of exposes) {
    expect(exposed?.exposes?.[key] ?? [], key).toEqual(eagerOf([outFileName]));
  }
  const named = Object.values(rows).flatMap(({ packages = [] }) => packages);
  const alone = shared.map(s => s.packageName).filter(name => !named.includes(name));
  expect(new Set(named).size).toBe(named.length);
  for (const [bundle, { packages = [], eager = [], other = [] }] of Object.entries(rows)) {
    expect(other.filter(file => graph[file]?.bundle !== bundle)).toEqual([]);
    const marked = packages.filter(name => shared.find(s => s.packageName === name)!.preload);
    expect(eager, packages.join()).toEqual(eagerOf(entriesOf(marked)));
  }
  for (const name of alone) {
    if (shared.find(s => s.packageName === name)!.preload) {
      expect(eagerOf(entriesOf([name])), name).toEqual([]);
    }
  }

  // While a page serves one bundle or none, the hashes it may leave out are of files it can't load.
  const groups = [
    ...Object.values(rows).map(({ packages = [], other = [] }) => ({ packages, other })),
    ...alone.map(name => ({ packages: [name], other: [] as string[] })),
  ];
  for (const used of [undefined, ...groups]) {
    const left = groups.filter(group => group !== used);
    const roots = [...exposes.map(e => e.outFileName), ...entriesOf(used?.packages ?? [])];
    // Two builds can write one entry file; it stays for the one in use.
    const entries = entriesOf(left.flatMap(g => g.packages)).filter(file => !roots.includes(file));
    const out = new Set([...entries, ...left.flatMap(g => g.other)]);
    expect([...out].filter(file => !integrity![file])).toEqual([]);
    const needed = reach(roots, file => filesIn(allImports(graph[file]!)));
    expect([...needed].filter(file => out.has(file))).toEqual([]);
  }
}
