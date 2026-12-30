import type { ExportEntry, Resolve } from '../domain/core/analyzer.contract.js';

/** Equal ids are the same binding. One that core cannot follow to its file starts with `?`. */
type BindingId = string;

export interface ExportSurface {
  names: ReadonlyMap<string, BindingId>;
  /** False when a value export may be missing from `names`. */
  complete: boolean;
}

type NamedEntry = Exclude<ExportEntry, { star: string }>;

interface Listed {
  named: ReadonlyMap<string, NamedEntry>;
  /** Null for one that resolves to no file. */
  stars: readonly (string | null)[];
}

/** Whether a surface shows that whoever exports it runs `file`: a name of it is declared there. */
export const isDeclaredIn = (file: string, { names }: ExportSurface): boolean =>
  [...names.values()].some(id => id.startsWith(`${file}#`));

/**
 * Follows exports across files as ES modules do; `null` for a file whose exports cannot be listed.
 * Remembers every answer, so it serves one state of the disk.
 */
export function linkExports(
  exportsOf: (file: string) => readonly ExportEntry[] | null,
  resolve: Resolve
): (file: string) => ExportSurface | null {
  const listed = remembered((file): Listed | null => {
    const entries = exportsOf(file);
    if (!entries) return null;
    const named = new Map<string, NamedEntry>();
    const stars: (string | null)[] = [];
    for (const entry of entries) {
      if ('star' in entry) stars.push(resolve(entry.star, file));
      // A value wins from a type of the same name.
      else if (!('type' in entry && named.has(entry.name))) named.set(entry.name, entry);
    }
    return { named, stars };
  });

  // The files that write a name, among `file` and all its stars lead to.
  const reach = remembered(file => {
    const writers = new Map<string, string[]>();
    const files = new Set<string | null>([file]);
    for (const f of files) {
      const list = f && listed(f);
      if (!list) {
        files.add(null);
        continue;
      }
      for (const name of list.named.keys()) {
        // No star carries a default.
        if (name === 'default' && f !== file) continue;
        if (!writers.get(name)?.push(f)) writers.set(name, [f]);
      }
      for (const star of list.stars) files.add(star);
    }
    return { writers, complete: !files.has(null) };
  });

  // None for a type, several for a name that ES exports as neither.
  const bindingsOf = (file: string, name: string, above: readonly string[] = []): BindingId[] => {
    const key = `${file}\0${name}`;
    if (above.includes(key)) return [];
    const candidates = reach(file).writers.get(name);
    // Not there, or in a file core cannot read.
    if (!candidates) return [`?${key}`];

    // Only a value hides what the stars below it carry. Searching for that is slow in a wide barrel,
    // so not for a name with nothing to hide.
    const search =
      candidates.length > 1 && candidates.some(f => !('type' in listed(f)!.named.get(name)!));
    const ids = new Set<BindingId>();
    let isType = false;
    const pending = new Set(search ? [file] : candidates);
    for (const f of pending) {
      const { named, stars } = listed(f)!;
      const entry = named.get(name);
      const found = entry ? follow(entry, f, [...above, key]) : [];
      for (const id of found) ids.add(id);
      if (found.length > 0) continue;
      isType ||= !!entry;
      if (search) for (const star of stars) if (star && listed(star)) pending.add(star);
    }
    // Compilers differ on whether a type hides a value of the same name.
    if (isType && ids.size > 0) ids.add(`?${key}`);
    return [...ids];
  };

  const follow = (entry: NamedEntry, file: string, above: readonly string[]): BindingId[] => {
    if ('type' in entry) return [];
    if ('local' in entry) return [`${file}#${entry.local}`];
    const target = resolve(entry.from, file);
    if (target && entry.imported !== '*') return bindingsOf(target, entry.imported, above);
    // A bundler gives each importer of a CommonJS file a namespace of its own.
    return [target && listed(target) ? `${target}#*` : `?${file}\0${entry.name}`];
  };

  return remembered(file => {
    if (!listed(file)) return null;
    const { writers, complete } = reach(file);
    const names = new Map<string, BindingId>();
    let undecided = false;
    for (const name of writers.keys()) {
      const ids = bindingsOf(file, name);
      if (ids.length === 1) names.set(name, ids[0]!);
      // Bindings core cannot follow may be one, which ES does export.
      else undecided ||= ids.some(id => id.startsWith('?'));
    }
    return { names, complete: complete && !undecided };
  });
}

export function remembered<T>(answer: (file: string) => T): (file: string) => T {
  const known = new Map<string, T>();
  return file => {
    if (!known.has(file)) known.set(file, answer(file));
    return known.get(file)!;
  };
}
