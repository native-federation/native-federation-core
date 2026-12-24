import * as path from 'path';
import type {
  FileReaderPort,
  FileWriterPort,
  HashPort,
} from '../../domain/utils/io-port.contract.js';
import { chunkStem, SCRIPT_EXTENSION, type ChunkFilesConfig } from '../../domain/core/chunk.js';
import { hashChunkContent, hashEntryContent } from '../../utils/hash.js';
import { lexSpecifiers, type SpecifierSpan } from '../../utils/lex-imports.js';
import {
  applyEdits,
  parseSourceMap,
  shiftSourceMap,
  shiftSourceMapText,
  SOURCE_MAP_COMMENT,
  type SpecifierEdit,
} from './specifier-edits.js';

type RenameDeps = FileReaderPort & FileWriterPort & HashPort;

// A relative specifier (`./x.js`) naming one of the files being renamed.
interface Reference {
  start: number;
  end: number;
  file: string;
}

// The bundler names a chunk after the build graph it belongs to, so the same bytes can land under
// two names and different bytes under one. Core therefore names every chunk after a hash of the
// bytes that will be served, dependencies first, because renaming a file changes the text of
// everything that imports it. `chunks` are named `<prefix><hash>`, and the entries in
// `entryStems` `<stem>.<hash>`, in the same pass, so an entry importing another follows its rename;
// `referrers` only get their references updated. Unless `relative`, a reference to a chunk is
// written as the target's stem, before hashing, so a name is a hash of the served bytes. A
// renamed file's old name is removed: in the shared cache, metadata does not track it, so clear()
// could not reap it.
export function renameByContentCore(
  io: RenameDeps,
  dir: string,
  chunks: string[],
  referrers: string[],
  { prefix, relative }: Required<ChunkFilesConfig>,
  entryStems: ReadonlyMap<string, string>
): Map<string, string> {
  const files = [...chunks, ...entryStems.keys()];
  const fileSet = new Set(files);
  const chunkSet = new Set(chunks);
  const renamed = new Map<string, string>();
  const identities = new Map<string, string>();
  const texts = new Map<string, string>();

  const textOf = (file: string): string => {
    let text = texts.get(file);
    if (text === undefined) {
      text = io.readText(path.join(dir, file));
      texts.set(file, text);
    }
    return text;
  };

  // Only import specifiers are references: a plain string naming a file is left alone.
  const lexReferences = (file: string): Reference[] => {
    let specifiers: SpecifierSpan[];
    try {
      specifiers = lexSpecifiers(textOf(file), file);
    } catch {
      // validateBareImports reports it.
      return [];
    }
    return specifiers.flatMap(({ specifier, start, end }) => {
      if (!specifier.startsWith('./')) return [];
      const target = specifier.slice(2);
      return fileSet.has(target) ? [{ start, end, file: target }] : [];
    });
  };

  const lexed = new Map<string, Reference[]>();
  const referencesOf = (file: string): Reference[] => {
    let references = lexed.get(file);
    if (references === undefined) {
      references = lexReferences(file);
      lexed.set(file, references);
    }
    return references;
  };

  const editsFor = (
    references: Reference[],
    nameOf: (reference: Reference) => string | undefined
  ): SpecifierEdit[] =>
    references.flatMap(reference => {
      const text = nameOf(reference);
      return text === undefined ? [] : [{ start: reference.start, end: reference.end, text }];
    });

  // How a reference to `file` is written once it is called `name`.
  const specifierOf = (file: string, name: string): string =>
    !relative && chunkSet.has(file) ? chunkStem(name) : `./${name}`;

  const renamedName = ({ file }: Reference): string | undefined => {
    const target = renamed.get(file);
    return target === undefined ? undefined : specifierOf(file, target);
  };

  const bodyOf = (file: string, nameOf = renamedName): string =>
    applyEdits(textOf(file), editsFor(referencesOf(file), nameOf)).replace(SOURCE_MAP_COMMENT, '');

  const assign = (file: string, identity: string): void => {
    const stem = entryStems.get(file);
    const extension = file.match(SCRIPT_EXTENSION)?.[0] ?? '';
    const target =
      stem === undefined
        ? `${prefix}${hashChunkContent(io, identity)}${extension}`
        : `${stem}.${hashEntryContent(io, identity)}${extension}`;
    const taken = identities.get(target);
    if (taken !== undefined && taken !== identity) {
      throw new Error(`Files with different content hash to the same name '${target}'.`);
    }
    identities.set(target, identity);
    renamed.set(file, target);
  };

  // A cycle is hashed as one unit: inside it the bundler's names are replaced by the position of
  // the referenced member, so the names it chose leave no trace in any member's name. The position
  // keeps the reference's form, bare or relative, and an entry's stem or the chunk prefix, so the
  // hash still covers the served bytes.
  const settleCycle = (members: string[]): void => {
    const cycle = new Set(members);
    const canonical = (file: string, position: (file: string) => string): string =>
      bodyOf(file, reference =>
        cycle.has(reference.file)
          ? specifierOf(
              reference.file,
              (entryStems.get(reference.file) ?? prefix) + position(reference.file)
            )
          : renamedName(reference)
      );
    const shape = new Map(members.map(file => [file, canonical(file, () => '#')]));
    const order = [...members].sort((a, b) => compare(shape.get(a)!, shape.get(b)!));
    const index = new Map(order.map((file, at) => [file, at]));
    const unit = order.map(file => canonical(file, at => `#${index.get(at)}`)).join('\n');
    const digest = io.hash('sha256', unit).base64();
    for (const file of order) assign(file, `${digest}\n${index.get(file)}`);
  };

  const importsOf = (file: string): string[] => referencesOf(file).map(({ file }) => file);
  const components = stronglyConnected(files, importsOf);
  for (const component of components) {
    const [only] = component;
    if (component.length === 1 && !importsOf(only!).includes(only!)) {
      assign(only!, bodyOf(only!));
    } else {
      settleCycle(component);
    }
  }

  // Written only once every name is final: inside a cycle a member is hashed before its partner
  // is renamed, so its text is settled here rather than at hashing time. Every source goes before
  // any target is written, as a bundler's name can be another chunk's content name.
  const outputs = files.map(file => {
    const target = renamed.get(file)!;
    const source = path.join(dir, file);
    const text = textOf(file);
    const edits = editsFor(referencesOf(file), renamedName);
    const mapPath = `${source}.map`;
    const shifted = io.exists(mapPath)
      ? shiftSourceMapText(mapPath, io.readText(mapPath), text, edits)
      : undefined;
    const map =
      shifted !== undefined && target !== file ? mapOfFile(mapPath, shifted, target) : shifted;
    const written = applyEdits(text, edits).split(`${file}.map`).join(`${target}.map`);
    return { file, target, written, map };
  });
  for (const { file, target, map } of outputs) {
    if (target === file) continue;
    io.remove(path.join(dir, file));
    if (map !== undefined) io.remove(path.join(dir, `${file}.map`));
  }
  for (const { target, written, map } of outputs) {
    io.writeText(path.join(dir, target), written);
    if (map !== undefined) io.writeText(path.join(dir, `${target}.map`), map);
  }

  for (const file of referrers) {
    const filePath = path.join(dir, file);
    const text = textOf(file);
    const edits = editsFor(referencesOf(file), renamedName);
    if (edits.length === 0) continue;
    io.writeText(filePath, applyEdits(text, edits));
    shiftSourceMap(io, `${filePath}.map`, text, edits);
  }

  for (const [file, target] of renamed) {
    if (file === target) renamed.delete(file);
  }
  return renamed;
}

// Tarjan's algorithm; a component is emitted after every component it references.
function stronglyConnected(nodes: string[], edges: (node: string) => string[]): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];

  const visit = (node: string): void => {
    index.set(node, index.size);
    low.set(node, index.get(node)!);
    stack.push(node);
    onStack.add(node);
    for (const next of edges(node)) {
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node)!, low.get(next)!));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node)!, index.get(next)!));
      }
    }
    if (low.get(node) !== index.get(node)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    components.push(component);
  };

  for (const node of nodes) if (!index.has(node)) visit(node);
  return components;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// A map names the file it maps in `file`; a renamed file's map has to say the new name.
function mapOfFile(mapPath: string, mapText: string, file: string): string {
  const map = parseSourceMap<{ file?: unknown }>(mapPath, mapText);
  if (typeof map.file !== 'string') return mapText;
  map.file = file;
  return JSON.stringify(map);
}
