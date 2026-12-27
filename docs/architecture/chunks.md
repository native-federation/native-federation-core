# Chunks

[Docs](../README.md) › Architecture

## Rules

- Chunks are published as unshared and scoped to the remote that emitted them. A chunk name is
  only meaningful within its own build, not a share key.
- A chunk is an output the adapter reports as `kind: 'chunk'`, and nothing else: a script the
  entries reach by import. Core keeps that mark on every output file, cached shared bundles
  included, so an entry or an asset is never a chunk, whatever it is named. Core names every
  chunk `<prefix><hash>` after the bytes it serves, keeping its script extension (`.js`, or `.mjs` for an `.mjs` chunk), in every mode, dev
  included, whatever the bundler called it, and whether or not the bundle splits: identical bytes
  keep one name across rebuilds and changed bytes always get a new one. `chunkFiles.prefix` in
  the federation config sets the prefix, `chunk-` by default, and may be empty; normalize throws
  on one that starts with `.` or has a character outside `[A-Za-z0-9._-]`, and a non-default one
  joins the shared cache key.
- Core names every production entry `<stem>.<hash>` after its final bytes, keeping its script
  extension, the stem being the entry's `outName` without its extension (a shared package's
  encoded name), in the same pass as the chunks: files are named dependencies first, a cycle as
  one unit, its entries' stems and the chunk prefix included, and every file that imports a
  renamed entry or chunk, by a static or dynamic import or a re-export, is rewritten and its source
  map shifted. Only those specifiers are rewritten, as the import lexer reports them: a plain
  string naming a file keeps the old name. A dev entry keeps its `outName`. Records and integrity
  use the final names.
- A rename never removes a file another rename of the same bundle just wrote: every file's new
  text is computed before any file is removed or written. A renamed file's source map moves with
  it and names it in `file`; a map that does not parse fails the build, naming the map file.
- Core hands every bundle's entry points to the adapter sorted by `outName` in code-unit order,
  so reordering the keys of a config does not rename its chunks.
- Shared packages, mappings and exposed modules are bundled apart.
- Mapping and exposed entries share one output directory, so their file names are unique across
  the run, ignoring case (a macOS or Windows disk does): an exposed key keeps its last segment, a
  mapping its import with every character outside `[A-Za-z0-9]` as `_`, and a name another entry
  already took, in any case, gets the first free `_2`, `_3` suffix. Exposed modules are named
  first, then mappings in bundle order.
- Every package, shared or mapping, is built in a bundle of its own unless its `build` says
  otherwise: `'pool'` builds the packages of one pool in one bundle, shared packages and mappings
  apart, and `'all'`, for mappings only, builds every mapping that sets no `build` in one. Every
  bundle is named `<segment>-<hash>`: the segment is the package name or pool label (`mappings` for
  `'all'`), lowercased with every character outside `[a-z0-9]` as `_`; the hash is 8 hex characters
  of the bundle's identity, JSON-encoded: `[platform, name]` for a shared package,
  `[platform, 'pool', label]` for its pool, `['mapping', name]` for a mapping,
  `['mapping', 'pool', label]` for its pool and `['mappings']` for `'all'`. It
  keeps names that fold alike (`@foo/bar`, `foo-bar`; `Foo`, `foo`) apart, on a case-insensitive
  disk too, and a browser build's bundles apart from a node build's. No name holds the platform.
  Two packages, shared or mapping, that still get one name throw, naming both; so do two pools.
- Code splitting (`chunks`) is set per bundle, by its packages, never by an entry point (see
  [Shared packages](shared-packages.md)). The packages of one bundle, a pool's or those of `'all'`,
  must agree on it, and one that leaves it out counts as `true`: a lone `chunks: false` fails the
  build, naming each package with its value. `build: 'package'` keeps such a package out, and
  `chunks: false` on every package builds the bundle without splitting. There is no top-level
  `chunks`: setting one throws, naming `fromPackageJson(…, { chunks })` and
  `fromTsConfig(…, { chunks })` (D75).
- The exposed bundle always splits (`chunks: true`): it holds every exposed module and lazy route
  of the remote, and no setting turns that off.
- A chunk is never a `shared` record: `chunks` at the root of `remoteEntry.json` lists them by
  bundle, and with `relative: false` `chunkImports` names all of them. Records are made from the
  config and the entry files, one per package. Both fields come from the output files, on every
  build and rebuild, so a cached bundle publishes the same as a fresh one. `chunks` follows the
  imports the bare-import check read, so it is made after that check.
- A chunk import stays what the bundler wrote, relative (`./chunk-x.js`), in every entry and chunk
  of every bundle kind; a rename only points it at the new name.
- `chunkFiles.relative: false` (default `true`) makes every chunk import bare: the rename writes
  each relative import of a chunk, in every entry and chunk of every bundle kind, as the chunk's
  new file stem (`chunk-x` for `chunk-x.js`), before hashing, so a name is a hash of the bytes
  served. An import of an entry stays relative, and a bare import in the bundler's output is
  never read as a chunk. `relative: false` joins the shared cache key. At finalize, a stem that equals a
  published shared or mapping name or an external fails the build, naming both; a wildcard
  external never covers a chunk.
- The bare-import check needs nothing for a relative chunk import; a relative import that names
  no published file fails the build (see [Published imports](published-imports.md)). With
  `relative: false`, `chunkImports` declares the bare chunk names.
- `build: 'pool'` builds the packages of one `pool` label in one bundle. A pool is one build,
  so one share scope: its packages must agree on their effective `shareScope` (an empty one is the
  default scope), or the build throws, naming them. A `pool` label, with or without `build: 'pool'`,
  on published packages in two scopes warns: the runtime forms one pool per scope. Core
  compares the label as written, so `'Vendor'` and `'vendor'`, or `'a.b'` and `'a_b'`, are two
  bundles and two families; the runtime only trims it first. One label with `build: 'pool'` on both
  a shared package and a mapping warns: they are two bundles, which the label only groups at
  runtime. The mappings of `'all'` need not agree on `shareScope`: `remoteEntry.json`
  groups them only in `chunks` and the debug `graph`, which say nothing about sharing.
- A bundle of several shared packages, a pool's, keeps every
  shared specifier bare, its members' own subpaths included, so a subpath a member does not
  publish stays unresolved; so does a bundle of one package with `chunks` off. A bundle of one
  package with `chunks` on, a pool of one included, drops only its own names, the package and its
  entry points; an external, a mapping or another shared key under its name stays bare. A mapping
  bundle always keeps every shared specifier bare. `pool` alone builds nothing together.
- Which packages share a chunk within one build is not promised; a shared chunk never creates
  more instances than inlining would. Coupling is done with `pool` (see Mapping packages).
- `chunks` has a row per shared or mapping bundle, by bundle name, and one named `exposed` for all
  exposed modules. No package or pool gets that name, since theirs end in a hash. Lists hold base
  file names, sorted, and an empty one is left out, as is a row with nothing to say:
  - `packages`: every package the bundle built, in `shared` order. The config says which, not the
    file names: two bundles can write one entry file, when names that fold alike (`to-kens`,
    `to_kens`) have entries of the same content.
  - `eager`: the chunks that static imports reach from any entry of its packages with `preload`.
  - `exposes`, only in `exposed`: the same per exposed module, by `key`.
  - `other`, only with `features.integrityHashes`: the bundle's remaining scripts, such as lazy
    chunks, workers and the chunks of packages without `preload`. A file that a second bundle emits
    too, `exposed` included, is in no `other`. `exposed` never has `other`: a page can always load it.
- With `integrityHashes`, a bundle of several packages always has a row, so a package in no row was
  built alone and has nothing to list. Without them a bundle has a row only for its `eager`.
- "Reach by static imports" is directly or through other files. The walk follows relative imports
  and, with `relative: false`, the bare chunk names; any other bare specifier ends it. It goes on
  through another owner's entry, which that owner publishes.
- `chunkImports` maps the bare name of every chunk the adapters reported, lazy ones included, to its
  file, sorted; it is left out when there are none. By default `remoteEntry.json` names no lazy chunk.
  With `features.integrityHashes`, `other` and `integrity` do, the latter so that a hand-made import
  map finds its hash, and with `features.importGraph`, `graph` does (see
  [Output files](output-files.md)); a build tool reads `fb.outputFiles`.
- `importmap.json` has no chunk rows by default; with `relative: false` it has one per `chunkImports`
  entry. Its `integrity` covers every script `remoteEntry.json` has a hash for, chunks
  included, whether a row maps it or not.
- A package's entry points are never split across bundles, so a shared or mapping package is
  built in one bundle and publishes one record (see [Mapping packages](mapping-packages.md)).
- A shared package or a mapping that sets `preload` is preloaded with the `eager` of its bundle. A
  host that preloads a package whose config does not set it gets no chunk hints for it.

## Why

- A chunk is code the bundler split out of one or more entry points. It has no package name,
  version or config of its own, so nothing downstream can tell whether the code it was split from
  asked to be a singleton, used a share scope, or was meant to stay private. A chunk the runtime
  shared by name could serve another build's bytes, or share state that was never meant to be
  shared.
- A chunk factored out of both a mapping and an exposed module would split one remote against
  itself, because the import map may serve that mapping from another remote.
- The runtime preloads a module's chunks next to the module itself. `modulepreload` does not
  fetch a module's dependencies, and an exposed module's relative chunk imports appear nowhere
  else in `remoteEntry.json`. A bare specifier resolves through the import map, possibly to
  another build's file, so only the runtime can name it. A lazy chunk is not listed: its own
  `import()` fetches it.
- An exposed bundle holds every lazy route of the remote, so its bundle list would preload far
  more than a module needs.
- Chunk imports stay relative because bare chunk names existed only to share chunks across
  remotes by name (core#141, 3.3.0), which chunks no longer are. A relative import resolves to the
  same file as the bare one in the normal case, and where the two differ the relative one is
  right: it resolves against the URL the module was actually served from, so a redirected remote,
  a symlinked node deployment, a nested remote on node, a worker and a merged `importmap.json`
  with same-named chunks from two remotes all keep working. The browser checks it against the
  import map's `integrity` by URL, so dropping the rows loses no subresource integrity as long as
  the runtime keys `integrity` by the URL the files are served from (see Limits).
- `relative: false` is for a host that maintains its own import map and wants to name chunks in it. It
  costs an import map row per chunk and breaks redirects, workers and symlinked node deployments
  (see Limits).
- An unset `chunks` counts as `true`, since without splitting each entry point has a copy of its
  package's private files: one package's `chunks: false` would silently split the state of another.
- Chunks belong to a build, not to a package, so they are listed by bundle. What a bare chunk name
  resolves to is a fact of the remote, so it has a field of its own, `chunkImports`. That is
  literal, so a runtime copies it into the remote's scope and derives nothing from a file name.
- `other` and the row of every pool let a runtime leave out the hashes of a bundle the page takes
  nothing from. A runtime cannot work that out itself: a lazy chunk is named by no record, and with
  an enforced Integrity-Policy the browser blocks a file whose hash is missing. That is also why a
  file two bundles emit is in no `other`: it would lose its hash with the first bundle not in use.
- A bundler orders the modules of a shared chunk by the order of the entries that import them,
  so the bytes, and with them the content name, follow entry order. Code-unit order does not
  depend on the locale.
- `chunkFiles` is the config's, not the adapter's: how a remote's chunks are named and whether
  they go through the import map is a fact about the app and its hosts. The file prefix and the
  import form sit in one object because both describe the chunk files the build writes; per
  package code splitting (`chunks`) is a property of a bundle and stays on the package. The adapter's report decides what
  a chunk is, because a name cannot: a dev entry can be named after its package, and a worker is
  a script that is no chunk. A bare stem that equals a shared,
  mapped or external name would be one key in the owner's scope for two things; the stems are
  content hashes known only once the files are written, so the check runs at finalize, not in
  normalize.
- `eager` starts from the packages with `preload` only: a list of every member's chunks would make
  one preloaded package of a pool slower than no preload. It takes all their entry points, because a
  package is published and loaded as one unit.
- Core names chunks itself rather than keeping the bundler's name with a fresh hash, so no rule
  per bundler decides where a hash starts; a reference that changes length is carried into the
  source maps.
- A file prefix with a character outside `[A-Za-z0-9._-]` breaks something downstream: a quote or
  backtick the import specifier that names the chunk, and `?`, `#`, `%` or a space an import map
  URL. One that starts with `.` makes every chunk a hidden file, which static hosts and dev
  servers commonly skip, so the chunks would 404 after a green build.

## Rejected

- Sharing chunks across remotes by name or content hash: a chunk carries no version or scope that
  would make that safe.
- Publishing each chunk as a `shared` record of its own, with the bundler's relative imports
  left in exposed and mapping bundles (`features.denseChunking: false`, the 4.x default): a second
  shape for the same chunks, and a chunk record that looks like a package to the runtime.
- Finding the references to rename by a pattern over quoted file names: it also rewrote a plain
  string or comment that names a chunk or entry (follow-ups/02).
- `eagerChunks` on every shared record and exposed module (the 5.0 pre-releases): a chunk that
  several packages of a pool import was repeated in each record, packages without `preload` had a
  list too, and nothing said which packages and lazy chunks were built together, so a runtime had to
  keep every hash.
- Naming a record's row by a `bundle` field on it: some orchestrators 4.x look that name up as a 4.x
  chunk list and crash. A separate `bundles` field next to `eagerChunks`: two places for one fact.
- A top-level chunk list per bundle with a `bundle` name on each shared record (4.x
  `denseChunking`, the first 5.0 shape): a preload package in a combined or pool bundle preloaded
  every member's chunks, a lazy chunk preloaded with the static ones, and a package built in two
  bundles split into two records.
- `build: 'separate'`, a bundle per entry point of a shared package or per paths key of a mapping
  package: each entry point inlined the private files it shares with its siblings, so Angular 22's
  `_currentInjector` existed three times (core#246). The package is the smallest unit of build.
- One combined bundle by default, for every shared package without `build` (`<platform>-shared`) and
  for every mapping without it (`mapping-bundle`): adding a package rebuilt them all, and code was
  split across packages that asked for nothing of the kind. For mappings `build: 'all'` is the
  opt-in.
- Building packages whose names fold to one bundle name in one bundle (the first 5.0 naming):
  unrelated packages kept each other's names bare and had to agree on `chunks`, so a bundle that
  was no pool held several packages by accident.
- A package that leaves `chunks` out taking the value of the others in its pool (the first 5.0
  rule): see Why.
- A top-level `chunks`, the exposed bundle's setting and the fallback of every package that set
  none (the first 5.0 shape): two places for one bundle setting. Without splitting, the exposed
  modules would each inline the code they share, so module state in it would exist once per
  module.
- Kind words and the platform in a bundle name (`<platform>-<package>-<hash>`,
  `<platform>-pool-<label>-<hash>`, `mapping-<package>-<hash>`, the second 5.0 naming): three
  shapes for one rule, with the clash checks of shared and mapping bundles apart. The identity in
  the hash keeps them apart instead.
- Replacing only the bundler's hash segment (`HASH_SEGMENT`): it had to guess where a hash starts
  in each bundler's naming, misread a hashless name ending in a word of eight characters, and took
  every script that was not an entry for a chunk.
- One record per pool, or rows that refer to another record's: a pool is a build and election label,
  not a package, and rows by reference leave a member served from another build without its chunks.
- The chunk import prefix on the wire (`chunkImportPrefix`, `chunkNames.importPrefix`, the 5.0
  pre-releases): every chunk import bare under `@nf-internal`, with its own regex, built-in ban,
  collision checks and unlisted-chunk finding, kept for a cross-remote sharing that chunks no
  longer do; it broke where a relative import works (see Why).
- Extension-kept bare names with one prefix row per scope (`@nf-internal/` → the remote's folder):
  the same runtime behaviour as relative imports, but it keeps the prefix machinery and the scope
  failures of bare names.
- Bare chunk names by default: they need an import map row per chunk and fail on a redirect, a
  symlinked node deployment and in workers; `chunkFiles.relative: false` keeps them for the hosts
  that want them.
- `chunkNames: { filePrefix }` and `features.chunksInImportMap` (the 5.0 pre-releases): two homes
  for one subject, and a feature flag named after the mechanism rather than the output.
- Rows keyed by import name, `{ "<prefix>/<name>": { file, initial? } }` (the first 5.0 shape):
  the prefix and the file repeat on every row, two and a half times the bytes of the lists, and a
  custom prefix had no field of its own.
- Lazy chunks in the list to preload, as `{ initial?, lazy? }` lists or as
  `[eager, file, specifier?]` tuples (the 5.0 pre-releases): by default no reader used the lazy rows
  or the specifier, a chunk's bare name repeated in every owner that reached it, and a tuple grows
  only by position.
- Rewriting chunk imports to bare stems in a pass before the rename, then renaming bare stems as
  well: the rename could no longer tell a chunk's stem from a package of the same name, and
  pointed the package import at the chunk.
- Taking every script that is not an entry for a chunk: a worker is one, and a bare import that
  spelled its name walked into it.
- Lists of hashes with one file template (`chunk-{hash}.js`): gzip and brotli cancel nearly all of
  the gain, one template does not cover `.js` and `.mjs` chunks, and every runtime would have to
  rebuild core's file names to look up `integrity`.

## Limits

- With `chunkFiles.relative: false`, a bare chunk import resolves through the owner's import map
  scope, which a runtime keys by the remote's URL. A remote whose files are served after a
  redirect, a node deployment reached through a symlink (a module's URL is its real path), and a
  worker (which has no import map) that loads a chunk all miss that scope, and the chunk does not
  resolve. The code needs an import map wherever it runs, on the server too. Relative imports, the
  default, have none of these failures, and an import map can still redirect one: its key is the
  chunk's full URL.
- A chunk an import map redirects resolves its own imports from its new URL. A relative one looks
  beside it, and a sibling copied there runs twice unless the map redirects it too; a bare one needs
  a scope covering the new URL, or a top-level row as in `importmap.json`.
- With `relative: false`, `importmap.json` maps the bare chunk names in its unscoped `imports`, so it
  serves one remote: two remotes' files merged into one map share a chunk whose content, and so
  whose name, they both have. Keep a non-empty `chunkFiles.prefix` there too: a scoped row
  `chunk-x` also covers a remote served under the same folder.
- Behind a redirect, a relative chunk import resolves against the URL the files were served from,
  so an `integrity` row keyed by the requested URL does not apply to it: without an
  Integrity-Policy the chunk loads unchecked, with one it is blocked. A runtime that keys a
  remote's rows by the URL its `remoteEntry.json` was finally served from keeps them in step when
  the files redirect the way the entry does.
- Code that a mapping and an exposed module both use is duplicated rather than split out.
- A colliding name is suffixed in config order, so reordering the colliding keys still swaps
  their file names and the chunks they lead to.
- Every package is a bundle, so more packages cost more cold-build time and memory: shared
  bundles run at once, mapping bundles one after another. A watch save rebuilds only the
  bundles it reaches ([File watcher](file-watcher.md)), each as a whole. `build: 'pool'` puts several
  packages in one, and `build: 'all'` the mappings (see
  [Mapping packages](mapping-packages.md#limits)).
- No setting turns splitting off for the exposed bundle; a remote whose exposed modules must not
  share chunks exposes them from separate builds.
- With `chunks: false`, a package bundle keeps its own entry points bare, so they import each
  other by name and a singleton exists once. Code the entry points share through private
  relative imports is still copied into each (core#246, the limit below).
- The first build of a builder lexes every published script, cached shared bundles included; a
  later one reuses what it read of a file that did not change (see
  [Published imports](published-imports.md)).
- Without code splitting, each entry point of a bundle inlines its own copy of the private files
  it shares with the other entry points (a relative import cannot be made external), so module
  state in those files exists once per entry point. `pool` alone does not help: it couples which
  build serves the packages, not their files. A package whose entry points share private files
  needs `chunks` on in its bundle, its own (the default) or its pool's.
- An unshared dependency two packages with bundles of their own both import is inlined into each.
  `build: 'pool'` splits it into one chunk, but that keeps one instance only where one build
  serves the remote's whole pool in that share scope: the runtime may still publish a member the
  serving build does not ship from another build, with its own copy.
- `eager` is one list for all packages of a bundle with `preload`, so when another remote serves one
  of two such packages, its chunks are preloaded with the other for nothing.
- A reference to a renamed chunk or entry that is no import, such as
  `new URL('./x.js', import.meta.url)`, keeps the old name and 404s. A file reached only that way
  is an asset by contract and keeps its name.

Enforced by: `src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/output/published-chunks.spec.ts`, `src/lib/core/chunks.real-bundler.spec.ts`,
`src/lib/core/chunk-files.spec.ts`,
`src/lib/core/build/rename-by-content.spec.ts`,
`src/lib/core/build/build-for-federation-chunks.spec.ts`,
`src/lib/core/build/shared-bundle-plan.spec.ts`,
`src/lib/core/build/mapping-bundle-plan.spec.ts`, `src/lib/core/real-bundler.spec.ts`
Issues: core#138, core#144, core#145, core#196, core#246, core#248, core#249
History: core#6 dense chunk list per bundle → core#141 content-named, shared by name → core#145
build-local, unshared, mappings built apart from exposed modules → 5.0 dense chunk list only,
`features.denseChunking` removed → 5.0 every exposed module and shared record lists its own
chunks; the per-bundle list and `bundle` removed → 5.0 the federation config sets the import
prefix → 5.0 a chunk is what the adapter reports as one; core names chunks `chunk-<hash>.js` and
production entries `<stem>.<hash>.js` → 5.0 the federation config sets the file prefix → 5.0 every
package is a bundle of its own; `'separate'` and the combined bundles removed, a `chunks`
disagreement in one bundle throws → 5.0 a pool is one bundle per label, named without a scope;
its packages agree on share scope, and a pool of one drops its own names (D68, D69, D71) → 5.0
a bundle name carries a hash of the exact package name or pool label, so names that fold alike
build apart and only a pool holds several packages (D72) → 5.0 every bundle is named
`<segment>-<hash of its identity>`, the platform and kind in the hash instead of in words, and one
clash check covers shared and mapping names (D74) → 5.0 `chunks` per package only, default `true`;
the exposed bundle always splits (D75) → 5.0 a rename rewrites only the specifiers the import
lexer reports → 5.0 `chunkImportPrefix` on the wire and `chunks` as sorted `initial`/`lazy` file
lists; rows keyed by import name removed → 5.0 chunk imports stay relative; prefix removed;
opt-in bare chunk imports; `chunks` as `[eager, file, specifier?]` tuples, the specifier
only where it is not `./<file>`; a chunk is what the adapter reports as one, cached bundles
included; `chunkNames.filePrefix` and the flag become `chunkFiles: { prefix, relative }` → 5.0
`eagerChunks` per owner and one `chunkImports` per remote replace the tuples → 5.0 mappings may
share a bundle again, on request: `build: 'pool'` and `build: 'all'` → 5.0 an unset `chunks`
counts as `true` in every bundle, so a lone `chunks: false` in a pool throws → 5.0 `chunks` by
bundle replaces `eagerChunks` per owner
Related: [Mapping packages](mapping-packages.md), [Build adapter](build-adapter.md),
[Output files](output-files.md)
