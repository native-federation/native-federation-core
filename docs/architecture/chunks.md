# Chunks

[Docs](../README.md) › Architecture

## Rules

**What a chunk is**

- A chunk is an output the adapter reports as `kind: 'chunk'`, and nothing else: a script the
  entries reach by import. Core keeps that mark on every output file, cached shared bundles
  included, and never judges by a file's name.
- A chunk belongs to the build that wrote it. It is never a `shared` record and never a share key.

**Bundles**

- Shared packages, mappings and exposed modules are bundled apart.
- Every package, shared or mapping, is built in a bundle of its own, all its entry points together,
  unless its `build` says otherwise: `'pool'` builds the packages of one `pool` label in one bundle,
  shared packages and mappings apart, and `'all'`, for mappings only, builds every mapping that sets
  no `build` in one (see [Mapping packages](mapping-packages.md)). A `pool` label alone builds
  nothing together.
- Every bundle is named `<segment>-<hash>`. The segment is the package name or pool label
  (`mappings` for `'all'`), lowercased, with `_` for every character outside `[a-z0-9]`, a leading
  one dropped. The hash is 8 hex characters of the bundle's identity: shared or mapping, package or
  pool, the exact name, and for a shared bundle the platform. So names that fold alike (`@foo/bar`,
  `foo-bar`; `Foo`, `foo`) stay apart, on a case-insensitive disk too, and so do a browser and a
  node build. Two bundles that still get one name throw, naming the packages.
- Code splitting (`chunks`) is set per package and `true` by default. The packages of one bundle, a
  pool's or those of `'all'`, must agree on it, and one that leaves it out counts as `true`: a lone
  `chunks: false` fails the build, naming each package with its value. `build: 'package'` keeps such
  a package out. A top-level `chunks` throws.
- The exposed bundle always splits, and no setting turns that off.
- A pool is one build, so one share scope: its packages must agree on their effective `shareScope`
  (an empty one is the default scope), or the build throws. The mappings of `'all'` need not.
- A `pool` label, with or without `build: 'pool'`, on published packages in two scopes warns: the
  runtime forms one pool per scope. One label with `build: 'pool'` on both a shared package and a
  mapping warns: they are two bundles, which the label only groups at runtime.
- Core compares a label as written: `'Vendor'` and `'vendor'`, or `'a.b'` and `'a_b'`, are two
  bundles and two families. The runtime only trims it.
- A bundle of one shared package with `chunks` on, a pool of one included, resolves the package and
  its entry points itself; an external, a mapping or another shared key under its name stays bare. A
  shared bundle of several packages, or with `chunks` off, keeps its own names bare too, so a
  subpath a member does not publish stays unresolved. A mapping bundle always keeps every shared
  name bare.
- Which packages share a chunk within one build is not promised; a shared chunk never creates more
  instances than inlining would. Coupling is done with `pool`.

**File names**

- Core names every chunk `<prefix><hash>` after the bytes it serves, in dev too, whatever the
  bundler called it: identical bytes keep one name across rebuilds and changed bytes always get a
  new one. `chunkFiles.prefix` sets the prefix, `chunk-` by default, and may be empty; one that
  starts with `.` or has a character outside `[A-Za-z0-9._-]` throws.
- Core names every production entry `<stem>.<hash>` after its final bytes, the stem being the
  entry's `outName` without its extension. A dev entry keeps its name.
- Both keep their script extension and are renamed in one pass, dependencies first, a cycle as one
  unit. Every import of a renamed file, static, dynamic or a re-export, is rewritten and the source
  map shifted. Only the specifiers the import lexer reports are: a plain string naming a file keeps
  the old name. Records and integrity use the final names.
- A renamed file's source map moves with it and names it in `file`; a map that does not parse fails
  the build, naming the map file.
- Core hands every bundle's entry points to the adapter sorted by `outName` in code-unit order,
  so reordering the keys of a config does not rename its chunks.
- Mapping and exposed entries share one output directory, so their file names are unique across
  the run, ignoring case (a macOS or Windows disk does): an exposed key keeps its last segment, a
  mapping its import with every character outside `[A-Za-z0-9]` as `_`, and a name another entry
  already took, in any case, gets the first free `_2`, `_3` suffix. Exposed modules are named
  first, then mappings in bundle order.

**Imports of chunks**

- A chunk import stays relative (`./chunk-x.js`), as the bundler wrote it; a rename only points it
  at the new name.
- `chunkFiles.relative: false` (default `true`) writes every import of a chunk as its new file stem
  (`chunk-x`), in every entry and chunk of every bundle kind, before hashing. An import of an entry
  stays relative, and a bare import in the bundler's output is never read as a chunk.
- `chunkImports` maps the bare name of every chunk, lazy ones included, to its file; it is left out
  when there are none. A stem that equals a published shared or mapping name or an external fails
  the build, naming both; a wildcard external never covers a chunk.

**What `remoteEntry.json` lists**

- `chunks` has a row per shared or mapping bundle, by bundle name, and one named `exposed` for all
  exposed modules. No package or pool gets that name, since theirs end in a hash. Lists hold base
  file names, sorted, and an empty one is left out, as is a row with nothing to say:
  - `packages`: every package the bundle built, in `shared` order.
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
- By default `remoteEntry.json` names no lazy chunk. `nf-graph.json` does (see
  [Output files](output-files.md)), and a build tool reads `fb.outputFiles`.
- A host that preloads a package whose config does not set `preload` gets no chunk hints for it.

## Why

- A chunk is code the bundler split out of one or more entry points. It has no package name,
  version or config of its own, so nothing downstream can tell whether the code it was split from
  asked to be a singleton, used a share scope, or was meant to stay private. A chunk the runtime
  shared by name could serve another build's bytes, or share state that was never meant to be
  shared.
- A chunk factored out of both a mapping and an exposed module would split one remote against
  itself, because the import map may serve that mapping from another remote.
- The adapter's report decides what a chunk is, because a name cannot: a dev entry can be named
  after its package, and a worker is a script that is no chunk.
- Core names chunks itself rather than keeping the bundler's name with a fresh hash, so no rule
  per bundler decides where a hash starts.
- A bundler orders the modules of a shared chunk by the order of the entries that import them,
  so the bytes, and with them the content name, follow entry order. Code-unit order does not
  depend on the locale.
- A relative import resolves against the URL the module was served from, so a redirected remote, a
  symlinked node deployment, a worker and a merged `importmap.json` all keep working.
  `relative: false` is for a host that maintains its own import map and wants to name chunks in it.
- An unset `chunks` counts as `true`, since without splitting each entry point has a copy of its
  package's private files: one package's `chunks: false` would silently split the state of another.
- The runtime preloads a module's chunks next to the module itself: `modulepreload` does not fetch
  a module's dependencies, and an exposed module's chunks appear nowhere else in
  `remoteEntry.json`. A bare specifier resolves through the import map, possibly to another build's
  file, so only the runtime can name it. A lazy chunk is not listed: its own `import()` fetches it.
- An exposed bundle holds every lazy route of the remote, so one list for the bundle would preload
  far more than a module needs.
- `eager` starts from the packages with `preload` only: a list of every member's chunks would make
  one preloaded package of a pool slower than no preload. It takes all their entry points, because a
  package is published and loaded as one unit.
- `packages` comes from the config, not from the file names: two bundles can write one entry file,
  when names that fold alike (`to-kens`, `to_kens`) have entries of the same content.
- `other` and the row of every pool let a runtime leave out the hashes of a bundle the page takes
  nothing from. A runtime cannot work that out itself: a lazy chunk is named by no record, and with
  an enforced Integrity-Policy the browser blocks a file whose hash is missing. That is also why a
  file two bundles emit is in no `other`: it would lose its hash with the first bundle not in use.
- `chunkFiles` is the config's, not the adapter's: how a remote's chunks are named and whether
  they go through the import map is a fact about the app and its hosts.
- A quote or backtick in the prefix breaks the import specifier that names the chunk, and `?`, `#`,
  `%` or a space an import map URL. A leading `.` makes every chunk a hidden file, which static
  hosts and dev servers commonly skip, so the chunks would 404 after a green build.

## Rejected

- Sharing chunks across remotes by name or content hash: a chunk carries no version or scope that
  would make that safe.
- Publishing each chunk as a `shared` record of its own (the 4.x default): it looks like a package
  to the runtime.
- One list of all chunks per bundle, for preloading (4.x `denseChunking`): a preloaded package then
  loads the chunks of every package in its bundle, lazy ones included.
- A chunk list on each shared record: a chunk that several packages of a pool import repeats in
  each, and nothing says which packages and lazy chunks were built together, so a runtime has to
  keep every hash.
- A `bundle` field on a record that names its row: some 4.x orchestrators look that name up as a
  4.x chunk list and crash.
- One record per pool, or rows that refer to another record's: a pool is a build and election label,
  not a package, and rows by reference leave a member served from another build without its chunks.
- Lazy chunks beside the ones to preload, told apart by a mark (4.x `initial`): no reader used the
  lazy rows.
- Lists of hashes with one file template (`chunk-{hash}.js`): gzip and brotli cancel nearly all of
  the gain, one template does not cover `.js` and `.mjs` chunks, and every runtime would have to
  rebuild core's file names to look up `integrity`.
- Bare chunk names by default, one by one or under a prefix (4.x `@nf-internal/`): they need import
  map rows and fail on a redirect, a symlinked node deployment and in workers.
- Writing bare stems in a pass before the rename: the rename cannot tell a chunk's stem from a
  package of the same name.
- `build: 'separate'`, a bundle per entry point (4.x): each entry point inlined the private files it
  shares with its siblings, so Angular 22's `_currentInjector` existed three times (core#246). The
  package is the smallest unit of build.
- One combined bundle by default, for every shared package or mapping without `build` (4.x): adding
  a package rebuilt them all, and code was split across packages that asked for nothing of the kind.
- A top-level `chunks`, for the exposed bundle and as a fallback for packages (4.x): two places for
  one bundle setting. Without splitting, the exposed modules would each inline the code they share,
  so module state in it would exist once per module.

## Limits

- With `chunkFiles.relative: false`, a bare chunk import resolves through the owner's import map
  scope, which a runtime keys by the remote's URL. A remote whose files are served after a
  redirect, a node deployment reached through a symlink (a module's URL is its real path), and a
  worker (which has no import map) that loads a chunk all miss that scope, and the chunk does not
  resolve. The code needs an import map wherever it runs, on the server too.
- A chunk an import map redirects, by its full URL when its imports are relative, resolves its own
  imports from its new URL. A relative one looks beside it, and a sibling copied there runs twice
  unless the map redirects it too; a bare one needs a scope covering the new URL, or a top-level row
  as in `importmap.json`.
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
- A remote whose exposed modules must not share chunks exposes them from separate builds.
- Without code splitting, the entry points of a bundle import each other by name, but each inlines
  its own copy of the private files they share (a relative import cannot be made external), so
  module state in those files exists once per entry point. A `pool` label alone does not help: it
  couples which build serves the packages, not their files. A package whose entry points share
  private files needs `chunks` on in its bundle.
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
History: the bundler's chunk names, with a fresh content hash → 5.0 `chunk-<hash>`; a `chunks` map
on each exposed module and, with `features.denseChunking`, a list per bundle → 5.0 one `chunks` by
bundle, always, and `denseChunking` removed
Related: [Mapping packages](mapping-packages.md), [Build adapter](build-adapter.md),
[Output files](output-files.md)
