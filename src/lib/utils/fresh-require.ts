import { createRequire } from 'module';
import { nodeIo } from './io/node-io-adapter.js';
import { logger } from './logger.js';

type Modules = NodeJS.Dict<NodeJS.Module>;
export type FreshRequire = (absPath: string, onOutdated: () => void) => unknown;

const cache: Modules = createRequire(import.meta.url).cache;
// What core added to Node's cache. Removing it for good can hand the process an empty module.
const added: Modules = {};

// Make one per shared run: it reads each file from disk once, hiding what earlier runs added.
export function createFreshRequire(): FreshRequire {
  // Not shared between runs: it keeps every module it loaded in memory.
  const require = createRequire(import.meta.url);
  // Node's cache as this run sees it.
  const fresh: Modules = {};

  return (absPath, onOutdated) => {
    // Node also remembers where a symlink pointed.
    const file = nodeIo.realpath(absPath);
    const held = new Set(Object.keys(cache));
    const earlier = Object.keys(added).filter(k => cache[k] === added[k] && fresh[k] !== added[k]);

    const loadFresh = (): unknown => {
      for (const key of earlier) delete cache[key];
      Object.assign(cache, fresh);
      try {
        return require(file);
      } finally {
        Object.assign(fresh, cache);
        for (const key of earlier) cache[key] = added[key];
      }
    };

    try {
      return loadFresh();
    } catch (e) {
      if (earlier.length === 0) throw e;

      // Node remembers resolved paths too, so a file that moved fails until the process restarts.
      onOutdated();
      const value: unknown = require(file);
      if (earlier.includes(file)) {
        logger.warn(
          `[native-federation] Could not load the current "${absPath}" (${e instanceof Error ? e.message : e}); ` +
            `its export names may be those of an earlier version. If the package itself is fine, restart the process.`
        );
      }
      return value;
    } finally {
      for (const key of Object.keys(cache)) if (!held.has(key)) added[key] = cache[key];
    }
  };
}
