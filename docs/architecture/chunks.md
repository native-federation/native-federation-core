# Chunks

[Docs](../README.md) › Architecture

## Rules

- Chunks are published as unshared and scoped to the remote that emitted them. A chunk name is
  only meaningful within its own build, not a share key.
- A chunk is an output the adapter reports as `kind: 'chunk'`, and nothing else: a script the
  entries reach by import. Core names every chunk `<filePrefix><hash>` after the bytes it serves,
  keeping its script extension (`.js`, or `.mjs` for an `.mjs` chunk), in every mode, dev
  included, whatever the bundler called it, and whether or not the bundle splits: identical bytes
  keep one name across rebuilds and changed bytes always get a new one. `chunkNames.filePrefix` in
  the federation config sets the prefix, `chunk-` by default, and may be empty; normalize throws
  on one that starts with `.` or has a character outside `[A-Za-z0-9._-]`, and a non-default one
  joins the shared cache key.
- Core names every production entry `<stem>.<hash>` after its final bytes, keeping its script
  extension, the stem being the entry's `outName` without its extension (a shared package's
  encoded name), in the same pass as the chunks: files are named dependencies first, a cycle as
  one unit, and every file that imports a renamed entry or chunk, by a static or dynamic import or
  a re-export, is rewritten and its source map shifted. Only those specifiers are rewritten, as
  the import lexer reports them: a plain string naming a file keeps the old name. A dev entry
  keeps its `outName`. Records and integrity use the final names.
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
- Every package, shared or mapping, is built in a bundle of its own; `build: 'pool'` builds the
  shared packages of one pool in one bundle. Every bundle is named `<segment>-<hash>`: the segment
  is the package name or pool label, lowercased with every character outside `[a-z0-9]` as `_`;
  the hash is 8 hex characters of the bundle's identity, JSON-encoded: `[platform, name]` for a
  shared package, `[platform, 'pool', label]` for a pool, `['mapping', name]` for a mapping. It
  keeps names that fold alike (`@foo/bar`, `foo-bar`; `Foo`, `foo`) apart, on a case-insensitive
  disk too, and a browser build's bundles apart from a node build's. No name holds a kind word or
  the platform. Two packages, shared or mapping, that still get one name throw, naming both.
  Code splitting (`chunks`) is set per bundle. Like
  the rest of a package's config, `chunks` comes from the package, never from one of its entry
  points (see [Shared packages](shared-packages.md)), so only the packages of a pool can disagree.
  They must agree on `chunks`, or the build throws; a package that leaves it out takes the
  others' value, else `true`. There is no top-level `chunks`: setting one throws, naming
  `fromPackageJson(…, { chunks })` and `fromTsConfig(…, { chunks })` (D75).
- The exposed bundle always splits (`chunks: true`): it holds every exposed module and lazy route
  of the remote, and no setting turns that off.
- A chunk is never a `shared` record. Each exposed module and each shared or mapping record lists
  in `chunks` every chunk it reaches, `initial` marking its static closure. Nothing else in
  `remoteEntry.json` names a chunk: there is no list per bundle and no bundle name on a record.
  Records are made from the config and the entry files, one per package, and get their lists from
  the files on disk, so a cached bundle publishes the same lists as a fresh one.
- Core rewrites an import of a chunk to its bare name under the import prefix the federation
  config sets (`chunkNames.importPrefix`, `@nf-internal` by default) in every entry and chunk of a
  shared bundle, and in the entries of a mapping or exposed bundle, a bundle that does not split
  included. A chunk-to-chunk import in a mapping or exposed bundle stays relative
  (`./chunk-x.js`).
- The import prefix is one bare segment and no Node built-in's name (`fs`, whose `fs/promises`
  would read as a chunk import), and none of the shared, mapping or external names may equal it or
  sit under it (an external `@x/*` with prefix `@x`), whether the config or the adapter declares
  them; normalize throws otherwise, naming where the name came from. It checks both prefixes
  themselves before the used-dependency scan and collisions after wildcard expansion, since a
  broad key such as `@*` only names something under the prefix once expanded. A broad wildcard
  that merely matches `<prefix>/` (`@*`, `*`) is no collision. A non-default prefix joins the
  shared cache key.
- Chunk imports are core's: the bare-import check decides an import under the prefix by the owner
  lists alone, and `externals` and `shared` never apply to it.
- `build: 'pool'` builds the shared packages of one `pool` label in one bundle. A pool is one build,
  so one share scope: its packages must agree on their effective `shareScope` (an empty one is the
  default scope), or the build throws, naming them. A `pool` label, with or without `build: 'pool'`,
  on published packages in two scopes warns: the runtime forms one pool per scope. The label is
  compared as written, like the runtime does, so `'Vendor'` and `'vendor'`, or `'a.b'` and `'a_b'`,
  are two bundles.
- A bundle of several packages, a pool's, keeps every
  shared specifier bare, its members' own subpaths included, so a subpath a member does not
  publish stays unresolved; so does a bundle of one package with `chunks` off. A bundle of one
  package with `chunks` on, a pool of one included, drops only its own names, the package and its
  entry points; an external, a mapping or another shared key under its name stays bare. `pool`
  alone builds nothing together.
- Which packages share a chunk within one build is not promised; a shared chunk never creates
  more instances than inlining would. Coupling is done with `pool` (see Mapping packages).
- An owner's `chunks` hold every file of its own build it reaches, directly or through each
  other: relative imports and this build's own chunks under the import prefix, static or a
  literal `import()`. Any other bare specifier ends the walk. The walk starts at an exposed
  module's file, or at every entry of a shared or mapping record, so a record's `initial` is the
  union over its entries. `chunks` is `{ initial?, lazy? }` (`ChunkFiles`): base file names,
  `initial` the files reached by static imports alone and `lazy` the rest. Each list is sorted in
  code-unit order, the two are disjoint, an empty list is omitted, and an owner that reaches no
  chunk has no `chunks`. The lists are computed from the output files on every build and rebuild,
  before the published imports are checked against them.
- `remoteEntry.json` names the import prefix once, as `chunkImportPrefix`, so a chunk's import
  name is `<chunkImportPrefix>/<file without /\.(m|c)?js$/>`. A chunk is imported under the prefix
  of the remote that built it: a runtime serving an owner from another remote's build takes the
  prefix from that remote's entry. The field describes the built files, which import that prefix,
  so a hook that edits `remoteEntry.json` must not rewrite it. Two chunks named alike but for
  `.js` and `.mjs` would get one import name; nothing checks it.
- A chunk several owners reach is listed by each of them, in that owner's own `initial` or
  `lazy`. Lists are never deduplicated across owners.
- A package's entry points are never split across bundles, so a shared or mapping package is
  built in one bundle and publishes one record (see [Mapping packages](mapping-packages.md)).
- A shared package or a mapping that sets `preload` preloads the `initial` chunks of its own
  record.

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
  another build's file, so only the runtime can name it.
- An exposed bundle holds every lazy route of the remote, so its bundle list would preload far
  more than a module needs; an exposed module gets its own lists, and the runtime preloads only
  its `initial` files.
- Lists of files plus one prefix rather than rows keyed by import name: the import name follows
  from the file, so a row per name repeated the prefix and the file on every chunk of every owner.
  The prefix is on the wire because a custom `importPrefix` cannot be guessed. The `lazy` list
  makes the lists complete enough to build an import map from: an entry file imports a lazy chunk
  by its bare name too.
- A bundler orders the modules of a shared chunk by the order of the entries that import them,
  so the bytes, and with them the content name, follow entry order. Code-unit order does not
  depend on the locale.
- The prefix is the config's, not the adapter's: core names chunks whatever the adapter, and the
  reason to change it, a name the app already uses, is the app's. A collision error then points
  at the file the user edits. The wire carries the prefix as `chunkImportPrefix`, so the runtime
  needs no setting.
- A name under the prefix that the build shares, maps or keeps external would be taken for a
  chunk. The bare-import check cannot catch it, because the chunk lists declare the chunk imports,
  so normalize does. A broad wildcard names nothing under the prefix; letting it skip chunk
  imports would only hide an unlisted chunk.
- A shared or mapping record is an owner like an exposed module. A package in a pool bundle
  shares that bundle with other packages, so a list per bundle would preload every member's chunks
  for one package, and the runtime would have to work out which chunks belong to which record.
  The lists are per record, not per entry point, because a record is published and loaded as one
  unit.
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
- A top-level chunk list per bundle with a `bundle` name on each shared record (4.x
  `denseChunking`, the first 5.0 shape): a preload package in a combined or pool bundle preloaded
  every member's chunks, a lazy chunk preloaded with the static ones, and a package built in two
  bundles split into two records.
- `build: 'separate'`, a bundle per entry point of a shared package or per paths key of a mapping
  package: each entry point inlined the private files it shares with its siblings, so Angular 22's
  `_currentInjector` existed three times (core#246). The package is the smallest unit of build.
- One combined bundle for every shared package without `build` (`<platform>-shared`), and one for
  every mapping without it (`mapping-bundle`): adding a package rebuilt them all, and code was split
  across packages that asked for nothing of the kind.
- Building packages whose names fold to one bundle name in one bundle (the first 5.0 naming):
  unrelated packages kept each other's names bare and had to agree on `chunks`, so a bundle that
  was no pool held several packages by accident.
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
- One record per pool, a chunk table per pool or bundle, a top-level `{ name: file }` table with
  owners listing only names, or rows that refer to another record's: a pool is a build and
  election label, not a package. Each brings back a join between records. A record or table per
  pool loses a member's own `initial`, a name table keeps one fact in two places, and rows by
  reference leave a member served from another build without its chunks.

- Rows keyed by import name, `{ "<prefix>/<name>": { file, initial? } }` (the first 5.0 shape):
  the prefix and the file repeat on every row, two and a half times the bytes of the lists, and a
  custom prefix had no field of its own.
- One list per owner with an index of the initial files: larger than two lists, and an index
  breaks when a hook edits the list.
- Lists of hashes with one file template (`chunk-{hash}.js`): gzip and brotli cancel nearly all of
  the gain, one template does not cover `.js` and `.mjs` chunks, and every runtime would have to
  rebuild core's file names to look up `integrity`.

## Limits

- Code that a mapping and an exposed module both use is duplicated rather than split out.
- A colliding name is suffixed in config order, so reordering the colliding keys still swaps
  their file names and the chunks they lead to.
- Every package is a bundle, so more packages cost more cold-build time and memory: shared
  bundles run at once, mapping bundles one after another. A watch save rebuilds every mapping
  bundle until a rebuild selects them by their `inputs`. `build: 'pool'`, or `.package()` for
  mappings, puts several in one.
- No setting turns splitting off for the exposed bundle; a remote whose exposed modules must not
  share chunks exposes them from separate builds.
- With `chunks: false`, a package bundle keeps its own entry points bare, so they import each
  other by name and a singleton exists once. Code the entry points share through private
  relative imports is still copied into each (core#246, the limit below).
- Every build lexes every published script, cached shared bundles included.
- Without code splitting, each entry point of a bundle inlines its own copy of the private files
  it shares with the other entry points (a relative import cannot be made external), so module
  state in those files exists once per entry point. `pool` alone does not help: it couples which
  build serves the packages, not their files. A package whose entry points share private files
  needs `chunks` on in its bundle, its own (the default) or its pool's.
- An unshared dependency two packages with bundles of their own both import is inlined into each.
  `build: 'pool'` splits it into one chunk, but that keeps one instance only where one build
  serves the remote's whole pool in that share scope: the runtime may still publish a member the
  serving build does not ship from another build, with its own copy.
- Each member of a pool lists the chunks of code no member shares that it reaches, so those rows
  repeat across members. Sharing that dependency removes them.
- A reference to a renamed chunk or entry that is no import, such as
  `new URL('./x.js', import.meta.url)`, keeps the old name and 404s. A file reached only that way
  is an asset by contract and keeps its name.

Enforced by: `src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/output/chunk-maps.spec.ts`, `src/lib/core/chunk-names.spec.ts`,
`src/lib/core/build/rename-by-content.spec.ts`,
`src/lib/core/build/build-for-federation-chunks.spec.ts`,
`src/lib/core/build/shared-bundle-plan.spec.ts`
Issues: core#138, core#144, core#145, core#196, core#246, core#249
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
lists; rows keyed by import name removed
Related: [Mapping packages](mapping-packages.md), [Build adapter](build-adapter.md),
[Output files](output-files.md)
