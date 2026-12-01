import * as path from 'path';
import type {
  FileReaderPort,
  FileWriterPort,
  HashPort,
} from '../../domain/utils/io-port.contract.js';
import { SCRIPT_EXTENSION, type ChunkNames } from '../../domain/core/chunk.js';
import { DEFAULT_HASH_LENGTH, hashChunkContent, hashEntryContent } from '../../utils/hash.js';
import {
  applyEdits,
  shiftSourceMap,
  SOURCE_MAP_COMMENT,
  type SpecifierEdit,
} from './rewrite-chunk-imports.js';
import { isScript } from '../../utils/script-file.js';

type RenameDeps = FileReaderPort & FileWriterPort & HashPort;

// The bundler's hash segment: 8 or more name characters after the last `-`, or exactly 8 after a
// `-`, `-` included (base64url). A trailing word like `-vendor` is not one.
const HASH_SEGMENT = /-([\w$]{8,}|[\w$-]{8})$/;

// `'./chunk-x.js'` as the bundler wrote it, or `'<importPrefix>/chunk-x'` after the rewrite, in
// quotes or backticks (Rolldown's minified dynamic import).
const CHUNK_NAME = `[^'"\`/]+`;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const chunkReference = (importPrefix: string): RegExp =>
  new RegExp(
    `(['"\`])(?:\\.\\/(${CHUNK_NAME})|${escapeRegExp(importPrefix)}\\/(${CHUNK_NAME}))\\1`,
    'g'
  );

// The bundler names a chunk after the build graph it belongs to, so the same bytes can land under
// two names and different bytes under one. The hash segment is therefore replaced by a hash of the
// bytes that will be served, dependencies first, because renaming a chunk changes the text of
// everything that imports it. Only `chunks` are renamed; `referrers` get their references updated.
export function renameChunksByContentCore(
  io: RenameDeps,
  dir: string,
  chunks: string[],
  referrers: string[],
  { importPrefix }: ChunkNames
): Map<string, string> {
  const references = chunkReference(importPrefix);
  const scripts = chunks.filter(isScript);
  const chunkSet = new Set(scripts);
  const byStem = new Map(scripts.map(file => [stemOf(file), file]));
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

  const chunkOf = (relative: string | undefined, bare: string | undefined): string | undefined => {
    const file = relative !== undefined ? relative : byStem.get(bare!);
    return file && chunkSet.has(file) ? file : undefined;
  };

  const referencedChunks = (text: string): string[] => {
    const found: string[] = [];
    for (const [, , relative, bare] of text.matchAll(references)) {
      const file = chunkOf(relative, bare);
      if (file) found.push(file);
    }
    return found;
  };

  const renameEdits = (text: string): SpecifierEdit[] => {
    const edits: SpecifierEdit[] = [];
    for (const { 0: match, 2: relative, 3: bare, index } of text.matchAll(references)) {
      const file = chunkOf(relative, bare);
      const target = file && renamed.get(file);
      if (!target || index === undefined) continue;
      edits.push({
        start: index + 1,
        end: index + match.length - 1,
        text: relative !== undefined ? `./${target}` : `${importPrefix}/${stemOf(target)}`,
      });
    }
    return edits;
  };

  const withRenames = (text: string): string => applyEdits(text, renameEdits(text));

  const bodyOf = (file: string): string =>
    withRenames(textOf(file)).replace(SOURCE_MAP_COMMENT, '');

  const assign = (file: string, identity: string): void => {
    const target = hashedName(io, file, identity);
    const taken = identities.get(target);
    if (taken !== undefined && taken !== identity) {
      throw new Error(`Chunks with different content hash to the same name '${target}'.`);
    }
    identities.set(target, identity);
    renamed.set(file, target);
  };

  // A cycle is hashed as one unit: inside it the bundler's names are replaced by the position of
  // the referenced member, so the names it chose leave no trace in any member's name.
  const settleCycle = (members: string[]): void => {
    const cycle = new Set(members);
    const canonical = (body: string, position: (file: string) => string): string =>
      body.replace(references, (match, quote: string, relative?: string, bare?: string) => {
        const file = chunkOf(relative, bare);
        return file && cycle.has(file) ? `${quote}${position(file)}${quote}` : match;
      });
    const shape = new Map(members.map(file => [file, canonical(bodyOf(file), () => '#')]));
    const order = [...members].sort((a, b) => compare(shape.get(a)!, shape.get(b)!));
    const index = new Map(order.map((file, at) => [file, at]));
    const unit = order.map(file => canonical(bodyOf(file), at => `#${index.get(at)}`)).join('\n');
    const digest = io.hash('sha256', unit).base64();
    for (const file of order) assign(file, `${digest}\n${index.get(file)}`);
  };

  const components = stronglyConnected(scripts, file => referencedChunks(textOf(file)));
  for (const component of components) {
    const [only] = component;
    if (component.length === 1 && !referencedChunks(textOf(only!)).includes(only!)) {
      assign(only!, bodyOf(only!));
    } else {
      settleCycle(component);
    }
  }

  // Written only once every name is final: inside a cycle a member is hashed before its partner
  // is renamed, so its text is settled here rather than at hashing time.
  for (const file of scripts) {
    const target = renamed.get(file)!;
    const source = path.join(dir, file);
    const text = textOf(file);
    const edits = renameEdits(text);
    shiftSourceMap(io, `${source}.map`, text, edits);
    io.writeText(
      path.join(dir, target),
      applyEdits(text, edits).split(`${file}.map`).join(`${target}.map`)
    );
    if (target === file) continue;
    io.remove(source);
    if (io.exists(`${source}.map`)) {
      io.copyFile(`${source}.map`, path.join(dir, `${target}.map`));
      io.remove(`${source}.map`);
    }
  }

  for (const file of referrers) {
    const filePath = path.join(dir, file);
    const text = io.readText(filePath);
    const edits = renameEdits(text);
    if (edits.length === 0) continue;
    io.writeText(filePath, applyEdits(text, edits));
    shiftSourceMap(io, `${filePath}.map`, text, edits);
  }

  for (const [file, target] of renamed) {
    if (file === target) renamed.delete(file);
  }
  return renamed;
}

// Names an entry `<stem>.<hash><ext>` after its final text and moves its source map along. The
// source goes too: in the shared cache, metadata does not track it, so clear() could not reap it.
export function renameEntryByContentCore(
  io: RenameDeps,
  dir: string,
  file: string,
  stem: string
): string {
  const source = path.join(dir, file);
  const text = io.readText(source);
  // The comment names the map after the entry, so it cannot be part of what names the entry.
  const body = text.replace(SOURCE_MAP_COMMENT, '');
  const extension = file.match(SCRIPT_EXTENSION)?.[0] ?? '';
  const target = `${stem}.${hashEntryContent(io, body)}${extension}`;
  io.writeText(path.join(dir, target), text.split(`${file}.map`).join(`${target}.map`));
  io.remove(source);
  if (io.exists(`${source}.map`)) {
    io.copyFile(`${source}.map`, path.join(dir, `${target}.map`));
    io.remove(`${source}.map`);
  }
  return target;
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

function stemOf(file: string): string {
  return file.replace(SCRIPT_EXTENSION, '');
}

function hashedName(io: HashPort, file: string, identity: string): string {
  const extension = file.match(SCRIPT_EXTENSION)?.[0] ?? '';
  const stem = stemOf(file);
  const segment = stem.match(HASH_SEGMENT);
  const length = segment ? segment[1]!.length : DEFAULT_HASH_LENGTH;
  const base = segment ? stem.slice(0, -segment[0].length) : stem;
  return `${base}-${hashChunkContent(io, identity, length)}${extension}`;
}
