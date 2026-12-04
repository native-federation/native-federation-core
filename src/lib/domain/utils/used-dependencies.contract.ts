import type { ImportToPath } from './mapped-path.contract.js';

export type UsedDependencies = {
  external: Set<string>;
  internal: ImportToPath;
  // Bare specifiers imported from inside a mapping, each with the first file that imports it.
  mappingImports?: ReadonlyMap<string, string>;
};
