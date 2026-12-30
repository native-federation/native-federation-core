import * as path from 'path';
import { toPosix } from './path-patterns.js';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { nodeIo } from './io/node-io-adapter.js';

// On Windows two tools can report one root with different drive-letter case. Correcting it at the
// root spares every later path comparison.
export function toDiskCaseCore(io: FileReaderPort, p: string): string {
  const real = io.realpathNative(p);
  if (real === p) return p;
  if (differsOnlyByCase(real, p)) return path.normalize(real);
  // In or below a symlink: only the folders above can be corrected.
  const dir = path.dirname(p);
  const onDisk = dir === p ? dir : toDiskCaseCore(io, dir);
  return onDisk === dir ? p : path.join(onDisk, path.basename(p));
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
