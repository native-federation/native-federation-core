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
- `features.importGraph` (default `false`) adds `graph`, who imports what, to `remoteEntry.json`:
  `{ bundles: Record<file, { static?, dynamic? }>[], sources: Record<name, string[]> }`. It is a debug
  option, meant for devtools: it makes the file larger and names source files and unshared packages,
  and its shape is not frozen (see [Public API](public-api.md)).
  - `bundles` has one item per bundle. Every script the import check could read is a key, by its
    published file name, `{}` when it imports nothing. The specifiers are as written, each once per list.
  - `sources` holds the imports the built files can hide, empty lists left out. An entry point of a
    shared package or a mapping package lists the entry points of its own package that its source
    imports, by name or by path; the list stops at the next entry point, also one of another mapping
    package, so it is not everything it reaches. A file of the adapter's `entryPoints`, keyed by its
    workspace-relative path with forward slashes, lists the bare names it imports, directly or
    through other workspace files, type and asset imports left out. That walk stops at a shared name,
    any other installed package, an external and a published mapping's entry, which it lists by name
    also when imported by path. An entry point that is an exposed module is left out, since its built
    file shows its imports. With nothing shared or mapped no walk runs, and `sources` is empty.
  - To read what an entry loads, start at its file, follow the relative imports within its bundle, and
    the bare names `chunkImports` maps, collect the other names, then add its `sources`.

## Why

- Core hashes, scans and publishes what the adapters write, and adapters post-process federation
  output (for example, copying it into locale folders). Each of these needs the same answer to
  "which files did this build produce?".
- Deriving that answer from `remoteEntry.json` misses files it does not name, and globbing the
  output directory picks up the application's own output too.

- No Native Federation package reads `importmap.json`; the runtime builds its own map from
  `remoteEntry.json`. Hosts that load an exposed bundle directly do read it, so a specifier missing
  there fails only for them.
- `graph` has two parts because the built files are the truth about what loads, but do not show
  everything. A bundle of one shared package with `chunks` on keeps its entry points' imports of
  each other inside, a mapping bundle keeps those written as a path inside, and core does not build
  the adapter's `entryPoints`.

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
- `graph` leaves out an `import()` of a computed specifier, and does not tell static from dynamic
  imports in `sources`. An edge in `bundles` says a file loads something, not that the entry uses it;
  one in `sources` may be an import the bundler dropped, or one the compiler can inject that no code
  uses, such as `tslib` with `importHelpers`.
- Two exposed modules that import each other only show a common chunk in `graph`.

Enforced by: `src/lib/core/output/validate-output-files.spec.ts`,
`src/lib/core/output/write-federation-outputs.spec.ts`, `src/lib/core/output/import-graph.spec.ts`,
`src/lib/core/cache/federation-cache.spec.ts`
Issues: core#177, core#178, core#181, core#204, core#248
History: 4.x a reported file that `remoteEntry.json` does not name only warns when missing → 5.0
every reported file missing from the output folder fails the build → 5.0 `importmap.json` maps only
bare specifiers, a relative chunk import gets no row, and `integrity` covers every hashed file
Related: [Build adapter](build-adapter.md), [Published imports](published-imports.md),
[Shared cache](shared-cache.md), [Chunks](chunks.md)
