import { isBuiltin } from 'module';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';

// Bare and one segment: not empty, no `.` or `/` in front, no `/`, `\`, `:`, quote or backtick.
const IMPORT_PREFIX = /^@?[\w-][\w.~-]*$/;

// see docs/architecture/chunks.md
export function assertValidImportPrefix(importPrefix: string): void {
  if (!IMPORT_PREFIX.test(importPrefix)) {
    throw new Error(
      `chunkNames.importPrefix '${importPrefix}' in the federation config is not a bare name of ` +
        'one segment; use letters, digits, `-`, `_`, `.` or `~`, optionally after a leading `@`.'
    );
  }
  if (isBuiltin(importPrefix)) {
    throw new Error(
      `chunkNames.importPrefix '${importPrefix}' in the federation config is the name of a Node ` +
        `built-in, so an import such as '${importPrefix}/x' would be taken for a chunk.`
    );
  }
}

export function assertNoImportPrefixCollision(
  config: NormalizedFederationConfig,
  adapterExternals: readonly string[]
): void {
  const { importPrefix } = config.chunkNames;
  // Only names under the prefix: a broad wildcard such as `@*` never applies to chunk imports.
  const fromConfig = 'shared, mapped or external in the federation config';
  const names: Array<[name: string, source: string]> = [
    ...[
      ...Object.keys(config.shared),
      ...Object.values(config.sharedMappings),
      ...config.externals,
    ].map((name): [string, string] => [name, fromConfig]),
    ...adapterExternals.map((name): [string, string] => [
      name,
      'an external the build adapter adds',
    ]),
  ];
  const taken = names.find(
    ([name]) => name === importPrefix || name.startsWith(importPrefix + '/')
  );
  if (taken) {
    throw new Error(
      `chunkNames.importPrefix '${importPrefix}' in the federation config collides with ` +
        `'${taken[0]}' (${taken[1]}), so an import of it would be taken for a chunk.`
    );
  }
}
