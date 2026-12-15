import type { ChunkFilesConfig } from '../domain/core/chunk.js';

// May be empty. A quote or backtick ends the specifier that names the chunk; `?`, `#`, `%` or a
// space an import map URL; a leading `.` makes every chunk a hidden file.
const PREFIX = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*)?$/;

// see docs/architecture/chunks.md
export function assertValidChunkFiles({ prefix }: Required<ChunkFilesConfig>): void {
  if (!PREFIX.test(prefix)) {
    throw new Error(
      `chunkFiles.prefix '${prefix}' in the federation config is not a plain file name ` +
        'prefix; use letters, digits, `.`, `_` or `-`, not starting with `.`, since hosts may not ' +
        'serve hidden files.'
    );
  }
}
