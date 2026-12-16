import { createRequire } from 'module';
import { nodeIo } from './io/node-io-adapter.js';

// Node keeps every module it loads, and the target of every symlink it followed, for the life of the
// process, so after an upgrade a plain `require` still returns the old version.
export function createFreshRequire(fromFile: string): (absPath: string) => unknown {
  const require = createRequire(fromFile);
  return absPath => {
    // Only what this call loads is forgotten: the process may hold the rest.
    const loaded = new Set(Object.keys(require.cache));
    try {
      return require(nodeIo.realpath(absPath));
    } finally {
      for (const file of Object.keys(require.cache)) {
        if (!loaded.has(file)) delete require.cache[file];
      }
    }
  };
}
