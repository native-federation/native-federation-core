# Output files

[Docs](../README.md) › Architecture

## Rules

- Every bundle reports every file it wrote, chunks, source maps and assets included, on a rebuild
  too, and what each one is (see [Build adapter](build-adapter.md)). Adapters write them flat into
  one output directory.
- That list is the single source for integrity hashes, import validation and adapter
  post-processing. Adapters read it as `fb.outputFiles`, not from a glob or from `remoteEntry.json`.
  The list itself is never published; `nf-graph.json` below does name its entries and chunks.
- An unreported or missing output file fails the build: an entry point no reported output names, and
  a reported file, assets included, that is not directly in the output directory. Core checks after
  each bundle, and again before it writes `remoteEntry.json`, so a later bundle that deletes an
  earlier one's files is caught before anything is published.
- A bundle returns the entry file of each specifier it built, per package. `remoteEntry.json`
  takes one record per package from the config, shared packages then mappings in config order,
  for each package with a built entry; a file the config does not list is never published.
- `importmap.json` maps every bare specifier `remoteEntry.json` publishes: shared packages, shared
  mappings, and with `chunkFiles.relative: false` the bare chunk names of `chunkImports`. A relative
  chunk import needs no row. Its `integrity` covers every file `remoteEntry.json` has a hash for,
  chunks included. A host without the runtime loads an exposed module with this map alone. Each url
  starts with `./`, relative to the map's file: a browser resolves an inlined map's urls against the
  document, so whoever inlines it rebases them to where the remote is served.

### `nf-graph.json`

Every build writes who imports what, and what was built together, to `nf-graph.json` beside
`remoteEntry.json`, which names it: `"importGraph": "nf-graph.json"`. It is meant for devtools, and
nothing loads it on a normal page view. A minor may add fields (see [Public API](public-api.md)).
Its content is one row per published entry and chunk, and one per bundle:

```json
{
  "files": { "p.js": { "static": ["./chunk-A.js"] }, "q.js": {}, "chunk-A.js": {} },
  "bundles": { "ui-3f2a9c01": { "build": "pool", "files": ["p.js", "q.js", "chunk-A.js"] } }
}
```

- `features.importGraph: false` writes neither the file nor the field, and deletes a file an
  earlier build left in the output folder. To turn it off for production only, decide it in the
  config: `features: { importGraph: process.env.STAGE !== 'production' }`, with the variable set
  where the production build runs. When one build goes from staging to production, leave the file
  out of the deploy instead.
- Give the file the same access rules as your scripts, and the same cache rules as
  `remoteEntry.json`: its name never changes.
- The field says that the build wrote the file, not that it was deployed: a reader takes a missing
  one as "imports unknown".
- It is not in `fb.outputFiles`, which lists what bundles reported. An adapter that copies
  `remoteEntry.json` elsewhere copies this file beside it.
- A row with neither `static` nor `dynamic` imports nothing. What a file without a row imports is
  unknown: core could not read it, or it is an asset, such as a web worker.
- `static` and `dynamic` (an `import()`) list the specifiers as written, each once per list. They
  are not resolved to files, since the page's import map may serve a package from another remote.
- `name` is only in a development build, on a chunk of a mapping or exposed bundle that some file
  imports with `import()`: the file name the adapter reported, hash included. It can show a source
  file's name.
- A row that is in neither the `entries` of `shared` nor the `outFileName` of `exposes` is a chunk.
  Never judge by its name or by a leading `./`: the chunk prefix is configurable, and `./x.js` can
  be a published entry point too.
- To read what an entry loads, start at its file and follow its relative specifiers and the bare
  names `chunkImports` maps, file by file; `./x.js` is the key `x.js`. Every other name is
  whatever the page's import map says, which may be a file in another remote's graph.
- `bundles` has a row for every bundle with a file in `files`, a lone entry included, under the name
  its row in `chunks` of `remoteEntry.json` has, if it has one. A file that two bundles emit is in both.
- `build` is the `build` option its packages or mappings were bundled by: `package`, `pool` or
  `all`, also when the pool or `all` holds one package. The build of all exposed modules, which has
  no such option, is `exposed`. A minor may add kinds.

## Why

- Core hashes, scans and publishes what the adapters write, and adapters post-process it (for
  example, copying it into locale folders). Each of these needs the same answer to "which files did
  this build produce?". `remoteEntry.json` does not name them all, and a glob of the output directory
  picks up the application's own output too.
- No Native Federation package reads `importmap.json`; the runtime builds its own map from
  `remoteEntry.json`. Hosts that load an exposed bundle directly do read it, so a specifier missing
  there fails only for them.
- The graph is on by default because the remotes on a development or staging server are production
  builds, made by teams that would otherwise each have to turn it on. The field holds a file name, so
  a reader needs no fixed name and makes no request for a remote without a graph.
- The graph is read from the built files, since they are what the browser follows: the source also
  names imports the bundler dropped, and misses the chunks.
- `name` is stated because a chunk named after its content does not say which lazy part of the app it
  is. It stays out of a production build because it shows the source name of every lazy page, which
  the published scripts do not. A shared bundle's chunks get no `name`: it would have to be kept in
  the shared cache, for code the app does not own.
- `bundles` is stated because the imports do not show it: two packages can be built together
  without sharing a chunk, and `chunks` in `remoteEntry.json` lists only what a runtime needs.

## Rejected

- Listing every file in the published `eager` and `exposes` lists of `chunks`: a runtime preloads
  what those lists hold.
- Only warning about a reported source map or stylesheet missing from the output folder (4.x): an
  adapter that reported files it never wrote went unnoticed.
- The graph in `remoteEntry.json`: every page view would download it, and a build that goes from
  staging to production could not leave it out.
- The graph in development builds only: it would be missing on deployed remotes, where it is needed.
- A `bundle` field on each file of the graph: two bundles can write the same file.

## Limits

- A file an adapter does not report is neither hashed nor checked, nor in the graph: an app the
  adapter builds beside the federation files, its own `main` file and lazy pages, is missing there.
- The graph has no edge for an `import()` of a computed specifier, `loadRemoteModule(...)` or
  `new Worker(...)`. An edge says a file loads something, not that a given entry uses it.
- A static `import` between two exposed modules is no edge from one file to the other in the graph:
  both import a chunk that holds the shared code. An `import()` is an edge.

Enforced by: `src/lib/core/output/validate-output-files.spec.ts`,
`src/lib/core/output/write-federation-outputs.spec.ts`, `src/lib/core/output/import-graph.spec.ts`,
`src/lib/core/cache/federation-cache.spec.ts`
Issues: core#177, core#178, core#181, core#204, core#248
History: 4.x `importmap.json` maps the chunks of every bundle, and hashes only the files it maps → 5.0
bare specifiers only, and `integrity` covers every hashed file
Related: [Build adapter](build-adapter.md), [Published imports](published-imports.md),
[Shared cache](shared-cache.md), [Chunks](chunks.md)
