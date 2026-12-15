import { describe, expect, it } from 'vitest';
import { assertValidChunkFiles } from './chunk-files.js';
import { DEFAULT_CHUNK_FILES, type ChunkFilesConfig } from '../domain/core/chunk.js';

// The config as withNativeFederation hands it over, defaults filled in.
const valid = (chunkFiles: Partial<ChunkFilesConfig>) => () =>
  assertValidChunkFiles({ ...DEFAULT_CHUNK_FILES, ...chunkFiles });

describe('assertValidChunkFiles', () => {
  it.each(['c.', 'nf_chunk-', 'v1.2-', ''])('accepts the file prefix %j', prefix => {
    expect(valid({ prefix })).not.toThrow();
  });

  // Quotes and backticks end the specifier that names the chunk; `?`, `#`, `%` and spaces an import
  // map URL; a `/` or `\` a flat file name; a leading `.` a hidden file that hosts may skip.
  it.each(["it's", 'a"b', 'a`b', 'a?b', 'a#b', 'a%b', 'a b', 'a/b', 'a\\b', '@scope-', '.', '.c-'])(
    "throws on the file prefix '%s', naming the federation config",
    prefix => {
      expect(valid({ prefix })).toThrow(
        /chunkFiles.prefix .* in the federation config is not a plain file name prefix/
      );
    }
  );

  it('throws on a file prefix that starts with a dot, saying why', () => {
    expect(valid({ prefix: '.chunk-' })).toThrow(
      /not starting with `.`, since hosts may not serve/
    );
  });
});
