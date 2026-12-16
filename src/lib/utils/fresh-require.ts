import { createRequire } from 'module';
import { nodeIo } from './io/node-io-adapter.js';
import { logger } from './logger.js';

type Modules = NodeJS.Dict<NodeJS.Module>;

// Module-level because Node's own module cache is: one per process, whatever builder loads.
const cache: Modules = createRequire(import.meta.url).cache;
let loaded: Modules = {};
const earlier: Modules = {};
const lastFile = new Map<string, string>();

// Make one per shared run: it forgets what earlier runs loaded, then loads each file once.
export function createFreshRequire(): (absPath: string) => unknown {
  const require = createRequire(import.meta.url);
  Object.assign(earlier, forgetLoaded());

  return absPath => {
    const load = (file: string, restored: Modules = {}) => {
      const held = new Set(Object.keys(cache));
      for (const [key, module] of Object.entries(restored)) if (!held.has(key)) cache[key] = module;
      try {
        const value: unknown = require(file);
        lastFile.set(absPath, file);
        return value;
      } finally {
        for (const key of Object.keys(cache)) if (!held.has(key)) loaded[key] = cache[key];
      }
    };

    // Node also remembers where a symlink pointed.
    const file = nodeIo.realpath(absPath);
    try {
      return load(file);
    } catch (e) {
      if (Object.keys(earlier).length === 0) throw e;

      // Node remembers resolved paths too, so a file that moved fails here.
      const fresh = forgetLoaded();
      try {
        const value = load(lastFile.get(absPath) ?? file, { ...fresh, ...earlier });
        logger.warn(
          `[native-federation] Could not load the current "${absPath}" (${e instanceof Error ? e.message : e}); ` +
            `its export names may be those of an earlier version. If it changed, restart the process ` +
            `and delete the cache folder.`
        );
        return value;
      } finally {
        Object.assign(earlier, forgetLoaded());
        loaded = fresh;
        Object.assign(cache, fresh);
      }
    }
  };
}

function forgetLoaded(): Modules {
  const modules = loaded;
  loaded = {};
  for (const [file, module] of Object.entries(modules)) {
    if (cache[file] === module) delete cache[file];
  }
  return modules;
}
