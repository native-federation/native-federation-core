import { createRequire } from 'module';
import { nodeIo } from './io/node-io-adapter.js';
import { logger } from './logger.js';

type Modules = NodeJS.Dict<NodeJS.Module>;
export type FreshRequire = (absPath: string, onOutdated: () => void) => unknown;

const cache: Modules = createRequire(import.meta.url).cache;
// What core added to Node's cache. Removing it for good can hand the process an empty module.
const added: Modules = {};
// By requested path, what core read last: Node keeps the first version it loaded.
const lastExports = new Map<string, unknown>();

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
      // What the process reloaded since wins.
      Object.assign(cache, { ...fresh, ...cache });
      try {
        return require(file);
      } finally {
        Object.assign(fresh, cache);
        for (const key of earlier) cache[key] = added[key];
      }
    };

    let value: unknown;
    try {
      value = loadFresh();
    } catch (e) {
      if (lastExports.has(absPath)) {
        // Node remembers resolved paths too, so a file that moved fails until the process restarts.
        onOutdated();
        logger.warn(
          `[native-federation] Could not load the current "${absPath}" (${e instanceof Error ? e.message : e}); ` +
            `its export names may be those of an earlier version. If the package itself is fine, restart the process.`
        );
        value = lastExports.get(absPath);
      } else {
        if (earlier.length === 0) throw e;
        // A file it needs may load only once per process, and Node still holds that one.
        value = require(file);
        onOutdated();
      }
    } finally {
      for (const key of Object.keys(cache)) if (!held.has(key)) added[key] = cache[key];
    }
    lastExports.set(absPath, value);
    return value;
  };
}
