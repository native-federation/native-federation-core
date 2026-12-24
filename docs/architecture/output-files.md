# Output files

[Docs](../README.md) › Architecture

## Rules

- Every bundle reports every file it wrote, chunks, source maps and assets included, on a rebuild
  too, and what each one is (see [Build adapter](build-adapter.md)). Adapters write them flat into
  one output directory.
- An unreported or missing output file fails the build: an entry point no reported output names,
  and a reported file not on disk directly in the output directory, checked after each bundle for
  every output it reported, assets included, and again before `remoteEntry.json` is written.
- That list is the single source for integrity hashes, import validation and adapter
  post-processing. It is exposed as `fb.outputFiles`, on the builder `federationBuilder.init`
  returns. The list itself is never published; the debug `graph` below does name the scripts in it.
- Before `remoteEntry.json` is written, core checks that every reported file is still on disk, so
  a later bundle that deletes an earlier one's files is caught before anything is published.
- Adapters post-process from `outputFiles`, not from a glob or from `remoteEntry.json`.
- `importmap.json` maps every bare specifier `remoteEntry.json` publishes, one entry each: shared
  packages, shared mappings, and with `chunkFiles.relative: false` the bare chunk names of
  `chunkImports`; a relative chunk import needs no row. Its `integrity` covers every file
  `remoteEntry.json` has a hash for, chunks included. It is read from the published records, so
  the two files cannot disagree, and its keys follow record order. A host without the runtime
  loads an exposed module with this map alone. Each url starts with `./`, relative to the map's
  file: a browser resolves an inlined map's urls against the document, so whoever inlines it
  rebases them to where the remote is served.
- A bundle returns the entry file of each specifier it built, per package. `remoteEntry.json`
  takes one record per package from the config, shared packages then mappings in config order,
  for each package with a built entry; a file the config does not list is never published.
- `features.importGraph` (default `false`) adds `graph` to `remoteEntry.json`: one flat map from the
  file name of a built script to `{ bundle, chunk?, name?, static?, dynamic? }`. It is a debug
  option, meant for devtools: it makes the file larger and shows how the app is built, and its shape
  is not frozen, so it may change in a minor (see [Public API](public-api.md)).
  - Every script the bare-import check ([Published imports](published-imports.md)) could read is a
    key. One with neither `static` nor `dynamic` imports nothing; what a script missing from the map
    imports is unknown.
  - `static` and `dynamic` (an `import()`) list the specifiers as written, each once per list. They
    are not resolved to files, since the page's import map may serve a package from another remote.
  - `bundle` is the bundle that wrote the file, to group by; one of them if several wrote it.
  - `chunk: true` marks a file the adapter reported as a chunk (see [Chunks](chunks.md)).
  - `name` is only on a chunk of a mapping or exposed bundle that some file imports with `import()`:
    the file name the adapter reported, hash included. It can show a source file's name.
  - To tell what a file is, look it up in the `entries` of `shared` and the `outFileName` of
    `exposes`, then check `chunk`. A script in neither list and without `chunk` is another asset,
    such as a web worker. Never judge by its name or by a leading `./`: the chunk prefix is
    configurable, and `./x.js` can be a published entry point too.
  - To read what an entry loads, start at its file and follow its relative specifiers and the bare
    names `chunkImports` maps, file by file; `./x.js` is the key `x.js`. Every other name is
    whatever the page's import map says, which may be a file in another remote's `graph`.

## Why

- Core hashes, scans and publishes what the adapters write, and adapters post-process federation
  output (for example, copying it into locale folders). Each of these needs the same answer to
  "which files did this build produce?".
- Deriving that answer from `remoteEntry.json` misses files it does not name, and globbing the
  output directory picks up the application's own output too.

- No Native Federation package reads `importmap.json`; the runtime builds its own map from
  `remoteEntry.json`. Hosts that load an exposed bundle directly do read it, so a specifier missing
  there fails only for them.
- `graph` is read from the built files, since they are what the browser follows. `bundle` is stated
  because two packages built together need not share a chunk, and `name` because a chunk named after
  its content does not say which lazy part of the app it is. A shared bundle's chunks get no `name`:
  the reported name would have to be kept in the shared cache, for code the app does not own.

## Rejected

- Listing the files in the published `eagerChunks` of exposed modules and shared records: the
  runtime preloads what those lists hold.
- A warning, not a failure, for a reported source map or stylesheet missing from the output folder
  (core#181): an adapter that reported files it never wrote went unnoticed.
- Deriving from shared chunks which packages are built together: chunks are named by content, so
  two bundles can hold a chunk of one name, and a pool without common code has none.
- Taking every edge of `graph` from source: it names imports the bundler dropped, and misses the
  chunks.

## Limits

- A file an adapter does not report is neither hashed nor checked.
- `graph` has no edge for an `import()` of a computed specifier, `loadRemoteModule(...)` or
  `new Worker(...)`. An edge says a file loads something, not that a given entry uses it.
- A static `import` between two exposed modules is no edge from one file to the other in `graph`:
  both import a chunk that holds the shared code. An `import()` is an edge.

Enforced by: `src/lib/core/output/validate-output-files.spec.ts`,
`src/lib/core/output/write-federation-outputs.spec.ts`, `src/lib/core/output/import-graph.spec.ts`,
`src/lib/core/cache/federation-cache.spec.ts`
Issues: core#177, core#178, core#181, core#204, core#248
History: 4.x a reported file that `remoteEntry.json` does not name only warns when missing → 5.0
every reported file missing from the output folder fails the build → 5.0 `importmap.json` maps only
bare specifiers, a relative chunk import gets no row, and `integrity` covers every hashed file
Related: [Build adapter](build-adapter.md), [Published imports](published-imports.md),
[Shared cache](shared-cache.md), [Chunks](chunks.md)
