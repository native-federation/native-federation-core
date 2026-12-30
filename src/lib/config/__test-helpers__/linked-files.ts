import * as path from 'path';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { linkExports } from '../link-exports.js';
import { standInAnalyzer } from './stand-in-analyzer.js';

/** File name to text. */
export type Files = Record<string, string>;

export const f = (name: string) => path.join(path.resolve('/w'), name);

export function linked(files: Files): ReturnType<typeof linkExports> {
  const io = createMemoryIo();
  for (const [name, text] of Object.entries(files)) io.setFile(f(name), text);
  const analyzer = standInAnalyzer(io);
  return linkExports(file => analyzer.exports(file), analyzer.resolver({}));
}

/** Core's rewrite test: `barrel` exports all of `deep` as the same bindings. */
export function carries(
  surfaceOf: ReturnType<typeof linkExports>,
  barrel: string,
  deep: string
): boolean {
  const target = surfaceOf(f(deep));
  const names = surfaceOf(f(barrel))?.names;
  if (!target?.complete || target.names.size === 0) return false;
  return [...target.names].every(([name, id]) => names?.get(name) === id);
}
