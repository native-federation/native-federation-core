import type {
  NormalizedMappingPackage,
  NormalizedSharedMappingsConfig,
} from '../domain/config/federation-config.contract.js';
import type { ImportToPath } from '../domain/utils/mapped-path.contract.js';

export interface MappingCollector {
  readonly mappings: ImportToPath;
  readonly keys: ReadonlyMap<string, string>;
  add(specifier: string, file: string, key: string): void;
}

// TypeScript's `paths` precedence between two keys that match one specifier: an exact key, else
// the longest prefix before '*', else the key listed first. See docs/architecture/shared-mappings.md.
export function keyPrecedence(
  keyOrder: readonly string[]
): (key: string, other: string) => boolean {
  const position = new Map(keyOrder.map((key, i) => [key, i]));
  const prefix = (key: string) => (key.includes('*') ? key.indexOf('*') : Infinity);
  return (key, other) =>
    prefix(key) !== prefix(other)
      ? prefix(key) > prefix(other)
      : (position.get(key) ?? Infinity) < (position.get(other) ?? Infinity);
}

// Of two keys that produce one specifier, keeps the file of the key `keyPrecedence` puts first. A
// key adding again replaces itself.
export function mappingCollector(keyOrder: readonly string[]): MappingCollector {
  const outranks = keyPrecedence(keyOrder);
  const mappings: ImportToPath = {};
  const keys = new Map<string, string>();
  return {
    mappings,
    keys,
    add(specifier, file, key) {
      const incumbent = keys.get(specifier);
      if (incumbent !== undefined && key !== incumbent && !outranks(key, incumbent)) return;
      mappings[specifier] = file;
      keys.set(specifier, key);
    },
  };
}

export interface MappingEntry {
  specifier: string;
  entryPoint: string;
  packageName: string;
  package: NormalizedMappingPackage;
}

export function mappingEntries(packages: NormalizedSharedMappingsConfig): MappingEntry[] {
  return Object.entries(packages).flatMap(([packageName, pkg]) =>
    Object.entries(pkg.entryPoints).map(([specifier, entryPoint]) => ({
      specifier,
      entryPoint,
      packageName,
      package: pkg,
    }))
  );
}
