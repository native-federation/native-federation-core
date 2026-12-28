import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { isOutsideNodeModules } from './path-patterns.js';

const TS_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts'];
const JS_EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs'];

export function resolveModuleFile(io: FileReaderPort, p: string): string | null {
  const abs = path.resolve(p);

  if (io.isFile(abs)) return abs;

  // An installed package may ship its source beside the script that runs.
  const extensions = isOutsideNodeModules(abs)
    ? [...TS_EXTENSIONS, ...JS_EXTENSIONS]
    : [...JS_EXTENSIONS, ...TS_EXTENSIONS];

  for (const ext of extensions) {
    if (io.isFile(`${abs}.${ext}`)) return `${abs}.${ext}`;
  }

  if (io.isDirectory(abs)) {
    for (const ext of extensions) {
      const indexPath = path.join(abs, `index.${ext}`);
      if (io.isFile(indexPath)) return indexPath;
    }
  }

  // A path spelled as the script a source file compiles to.
  const sources = [abs.replace(/\.([mc]?)js$/, '.$1ts'), abs.replace(/\.js$/, '.tsx')];
  return sources.find(source => io.isFile(source)) ?? null;
}
