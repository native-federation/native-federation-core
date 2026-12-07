import type { ImportToPath } from './mapped-path.contract.js';

export type UsedDependencies = {
  external: Set<string>;
  // The first file or package folder, workspace-relative, that imports each external specifier.
  importers?: ReadonlyMap<string, string>;
  internal: ImportToPath;
  // The alias key each internal specifier came from.
  internalKeys: ReadonlyMap<string, string>;
  // Bare specifiers imported from inside a mapping, each with the first file that imports it.
  mappingImports?: ReadonlyMap<string, string>;
};
