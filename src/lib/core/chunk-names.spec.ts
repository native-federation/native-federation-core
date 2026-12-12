import { describe, expect, it } from 'vitest';
import { assertNoImportPrefixCollision, assertValidChunkNames } from './chunk-names.js';
import type { NormalizedFederationConfig } from '../domain/config/federation-config.contract.js';
import { DEFAULT_CHUNK_NAMES, type ChunkNames } from '../domain/core/chunk.js';
import { mappingPackages } from '../config/__test-helpers__/mapping-packages.js';
import { clustered } from '../config/__test-helpers__/shared-packages.js';

const config = (overrides: Partial<NormalizedFederationConfig> = {}) =>
  ({
    shared: {},
    sharedMappings: {},
    externals: [],
    ...overrides,
  }) as unknown as NormalizedFederationConfig;

// The names as withNativeFederation hands them over, defaults filled in.
const valid = (chunkNames: Partial<ChunkNames>) => () =>
  assertValidChunkNames({ ...DEFAULT_CHUNK_NAMES, ...chunkNames });

const check =
  (importPrefix: string, cfg = config(), adapterExternals: string[] = []) =>
  () =>
    assertNoImportPrefixCollision(
      { ...cfg, chunkNames: { ...DEFAULT_CHUNK_NAMES, importPrefix } },
      adapterExternals
    );

describe('assertValidChunkNames', () => {
  it.each(['@nf-internal', '@acme-chunks', 'nf_chunks', '@a.b', '@x~y'])(
    'accepts the import prefix %s',
    prefix => {
      expect(valid({ importPrefix: prefix })).not.toThrow();
    }
  );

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

  // One whitelist pattern covers every way a prefix can fail to be one bare segment.
  it.each([
    '',
    './chunks',
    '.chunks',
    '/abs',
    'C:\\chunks',
    'https://cdn/x',
    'node:x',
    '@scope/',
    '@scope/chunks',
    'a\\b',
    "it's",
    'a"b',
    'a`b',
    '@',
    'a b',
  ])("throws on the import prefix '%s', naming the federation config", importPrefix => {
    expect(valid({ importPrefix })).toThrow(
      /chunkNames.importPrefix .* in the federation config is not a bare name of one segment/
    );
  });

  // With the prefix `fs`, the bare-import check would take a node bundle's `fs/promises` for a
  // chunk and report it unlisted. Rejected on every platform: whatever the running Node lists.
  it.each(['fs', 'path', 'stream', 'process'])(
    "throws on the import prefix '%s', a Node built-in",
    importPrefix => {
      expect(valid({ importPrefix })).toThrow(
        `chunkNames.importPrefix '${importPrefix}' in the federation config is the name of a Node built-in`
      );
    }
  );
});

describe('assertNoImportPrefixCollision', () => {
  // Only a name equal to the prefix or under `<prefix>/` collides: an import of it would be taken
  // for a chunk. The bare-import check cannot catch it, because the owner maps declare the chunk
  // imports.
  it.each([
    ['a shared package equal to it', config({ shared: clustered({ '@x': {} }) })],
    ['a shared package under it', config({ shared: clustered({ '@x/chunks': {} }) })],
    ['a mapping under it', config({ sharedMappings: mappingPackages({ '@x/a': '/ws/libs/a' }) })],
    ['an external equal to it', config({ externals: ['@x'] })],
    ['a wildcard external under it', config({ externals: ['@x/*'] })],
  ])('throws when %s, naming the federation config', (_, cfg) => {
    expect(check('@x', cfg)).toThrow(
      /collides with '.*' \(shared, mapped or external in the federation config\)/
    );
  });

  it("names the build adapter's externals when one of them collides", () => {
    expect(check('@x', config(), ['@x/dev-client'])).toThrow(
      "collides with '@x/dev-client' (an external the build adapter adds)"
    );
  });

  it('accepts a name that only starts with the prefix', () => {
    const cfg = config({ shared: clustered({ '@xy': {} }), externals: ['@xy/*'] });
    expect(check('@x', cfg)).not.toThrow();
  });

  // They match `<prefix>/...` but name nothing under it; the bare-import check keeps them off chunk
  // imports.
  it.each([['@*'], ['*']])('accepts the broad wildcard external %s', external => {
    const cfg = config({ externals: [external] });
    expect(check('@nf-internal', cfg)).not.toThrow();
    expect(check('@x', cfg)).not.toThrow();
  });

  it('checks the default prefix too', () => {
    expect(check('@nf-internal', config({ externals: ['@nf-internal/*'] }))).toThrow(
      /'@nf-internal' in the federation config collides with '@nf-internal\/\*'/
    );
  });
});
