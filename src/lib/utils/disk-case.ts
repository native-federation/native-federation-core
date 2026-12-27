import * as path from 'path';
import { toPosix } from './path-patterns.js';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { nodeIo } from './io/node-io-adapter.js';

// On Windows two tools can report one root with different drive-letter case. Correcting it at the
// root spares every later path comparison.
export function toDiskCaseCore(io: FileReaderPort, p: string): string {
  const real = io.realpathNative(p);
  if (real === p || !differsOnlyByCase(real, p)) return p;
  return path.normalize(real);
}

/** Corrects case only: keeps symlinked spellings, and returns a missing path unchanged. */
export function toDiskCase(p: string): string {
  return toDiskCaseCore(nodeIo, p);
}

// realpath also resolves symlinks, so allowing more than a case difference would move pnpm,
// `npm link` and `preserveSymlinks` off the path they were handed.
function differsOnlyByCase(a: string, b: string): boolean {
  const strip = (s: string) => toPosix(s).replace(/\/+$/, '').toLowerCase();
  return strip(a) === strip(b);
}
