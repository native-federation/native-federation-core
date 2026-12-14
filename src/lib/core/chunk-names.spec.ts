import { describe, expect, it } from 'vitest';
import { assertValidChunkNames } from './chunk-names.js';
import { DEFAULT_CHUNK_NAMES, type ChunkNames } from '../domain/core/chunk.js';

// The names as withNativeFederation hands them over, defaults filled in.
const valid = (chunkNames: Partial<ChunkNames>) => () =>
  assertValidChunkNames({ ...DEFAULT_CHUNK_NAMES, ...chunkNames });

describe('assertValidChunkNames', () => {
  it.each(['c.', 'nf_chunk-', 'v1.2-', ''])('accepts the file prefix %j', filePrefix => {
    expect(valid({ filePrefix })).not.toThrow();
  });

  // Quotes and backticks end the specifier that names the chunk; `?`, `#`, `%` and spaces an import
  // map URL; a `/` or `\` a flat file name; a leading `.` a hidden file that hosts may skip.
  it.each(["it's", 'a"b', 'a`b', 'a?b', 'a#b', 'a%b', 'a b', 'a/b', 'a\\b', '@scope-', '.', '.c-'])(
    "throws on the file prefix '%s', naming the federation config",
    filePrefix => {
      expect(valid({ filePrefix })).toThrow(
        /chunkNames.filePrefix .* in the federation config is not a plain file name prefix/
      );
    }
  );

  it('throws on a file prefix that starts with a dot, saying why', () => {
    expect(valid({ filePrefix: '.chunk-' })).toThrow(
      /not starting with `.`, since hosts may not serve/
    );
  });
});
