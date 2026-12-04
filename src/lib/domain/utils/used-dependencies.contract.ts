import type { ImportToPath } from './mapped-path.contract.js';

export type UsedDependencies = {
  external: Set<string>;
  internal: ImportToPath;
  // The alias key each internal specifier came from; absent, the specifier itself.
  internalKeys?: ReadonlyMap<string, string>;
  // Bare specifiers imported from inside a mapping, each with the first file that imports it.
  mappingImports?: ReadonlyMap<string, string>;
};
