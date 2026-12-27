# Shared cache

[Docs](../README.md) › Architecture

## Rules

- Each shared bundle is cached on disk per project, in a folder of its own, and copied into the
  output directory on a hit. The project folder is named after the config's `name`, which must be
  set, contain a letter or digit, and be unique per workspace.
- A cache entry holds the bundle's files and the entry file of each specifier, per package; never
  a record. Records are made from the config and the run's versions on every build, so a hit and a fresh build publish
  the same record.
- Core creates and owns the cache. The adapter passes only the root folder, `cacheRoot`, resolved
  against `workspaceRoot`; core keeps its files under `<cacheRoot>/<name>` and may empty that
  folder when the core version changes. Normalize therefore throws on a `cacheRoot` that is the
  workspace root or a folder above it. A `cacheRoot` inside the workspace is the user's choice and
  core does not check it, so `<cacheRoot>/<name>` must not be a source folder. An adapter keeps its
  own caches in a folder it names outside `<cacheRoot>/<name>`, keyed by what changes their format.
- No switch turns the cache off. A wrong cache is fixed by deleting the cache folder.
- The key covers one tuple per package, plus the core version, the relevant config and flags, and an
  identity the adapter declares (`sharedCacheKey`, which `federationBuilder.init` requires). A
  package's tuple holds its name, its entry points, its installed version, its pinned one, a custom
  entry's file and `esm`, the `package.json` it is read from, and its content signal. The installed
  version is empty for a custom entry and a package pinned through `requiredVersion: { version }`
  whose `package.json` has none; there is no fallback to a declared one. The pinned version is the
  byte proxy for those two: a custom entry's own, or `requiredVersion: { version }`.
- A field only `remoteEntry.json` reads stays out of the key: the range, `singleton`,
  `strictVersion`, `shareScope`, `pool` and `preload`, so changing one hits. `pool` reaches the
  bytes only through the bundle name, which names the cache entry; `shareScope` never reaches
  them. The config's `platform` stays out of the key too: the bundle name hashes it, so a browser
  and a node build of one app keep entries of their own.
- A dev build's entry is `<bundle>.dev`, its metadata and folder; a bundle name never holds a
  `.`, so no other bundle's entry can share it.
- One path rule: the normalized config holds absolute paths (`packageJson`, a custom entry's
  `entryPoint`, a globbed secondary's file, a mapping's alias target; an exposed file as given),
  and everything that feeds a hash uses their workspace-relative posix form: the key and the
  entry path in a dev name. So one workspace at two roots shares a key and gets the same file
  names.
  Every feature flag joins the key but two: `strictImports`, which only decides whether a finished
  build throws, and `importGraph`, which only decides whether `nf-graph.json` is written; every
  build works it out again, a cache hit included. `chunkFiles` fields that differ from the
  defaults (a custom prefix, `relative: false`) join it by name, since a cached bundle holds its
  chunks under their final names and its chunk imports as written; the defaults add nothing, so
  existing keys stay valid.
- In a dev build, a shared entry file's name hashes its version, its entry point, its content
  signal and the bundle's cache key, so a hit and a fresh build agree, and a change the key does
  not read never renames it. A rebuild under an unchanged key, such as a stale `bareImports`, an
  upgraded dependency or an mtime miss, keeps the name with new bytes. Dev servers revalidate dev
  files.
- An entry's metadata lists which of its files are chunks, so a hit lists the same chunks as the
  build that wrote it (see [Chunks](chunks.md)).
- A hit is also checked against what the bundle can have inlined, which the key does not hold:
  - the current plan, so a package the bundle now keeps bare (its `bareImports`) is not left
    inlined in a cached bundle;
  - the installed dependencies, so an upgraded one does not stay inlined at its old version. Core
    walks from the bundle's packages through the dependencies each package.json declares, stops at a
    name the bundle keeps bare, and compares which version each package gets with what the entry
    recorded. Every run resolves them again, because pnpm can leave the old version on disk. The
    record tells copies of one version apart by number, so a dedupe is seen, and holds no path, so a
    moved workspace or a reinstall of the same tree still hits. An unreadable package.json is
    recorded by its content. A custom entry is walked from the nearest package.json above its file
    that declares dependencies, within its installed package if it is in one. For a file of the
    workspace itself that can be the app's: it may import any of the app's dependencies, so an
    upgrade of one that is not kept bare rebuilds the entry.
    A bundle with a CommonJS package core loaded for its export names is walked past the names kept
    bare as well: loading it ran those too, and it can re-export them. So an upgrade of any
    dependency, direct or not, rebuilds such a bundle, also when its names stay the same.
- When in doubt, the cache misses. An entry with unreadable metadata or a missing file is a miss
  too.
- Packages outside every `node_modules` (npm-linked, or placed with `packageJson`) are also keyed
  on their content, one signal per package that each of its entry points takes.
- A bundle holding several packages (a `build: 'pool'` bundle) is one cache entry: a change to any of its packages, or to which packages it
  holds, misses it for all of them.
- A hit runs no build, so data an adapter needs from that build is stored with the cache entry
  (`cacheData`).
- Core learns a CommonJS package's export names by loading it in Node, which keeps a module for the
  life of the process. So each shared run loads it anew with what earlier runs loaded hidden, then
  puts Node's cache back, and the process around the build keeps the modules it has.
- When the current files of such a package do not load, core uses the names it read last, warns, and
  does not cache the bundle, so a new process reads them again. A package it has not read before is
  loaded with what Node still holds: if that works the bundle is not cached either, and if not the
  package is default-only and cached, as in a first run.
- A shared run replaces the previous results only when every shared bundle has finished. A failed
  run keeps the last complete set, and the next build redoes every shared bundle.
- Chunk lists are not cached: every build derives them from the files a hit copies back, so a warm
  build publishes what a cold one does. A change to what a cache entry stores within one minor
  bumps the cache layout, which purges the whole folder once.
- Deleting the cache folder is always safe.

## Why

- Bundling shared packages is the slowest part of a build, and its inputs rarely change. A cache
  that serves stale bytes is worse than none: the import map would serve code that does not match
  its version, or keep a package inlined after it has become shared.
- The adapter produces the bytes, so only the adapter knows which of its options change them.
- An edit to an npm-linked package does not change its version, so the version alone cannot
  invalidate it.

## Rejected

- An adapter option naming the cache folder (`projectName`) apart from the config's `name`: one
  build had two identities. A missing `name` no longer falls back to a shared default folder.
- A switch that turns the cache off (`cacheExternalArtifacts`): the uncached path was a second
  build path to keep correct, and deleting the folder already fixes a wrong cache.
- Loading CommonJS packages in a child process: always current, but it costs processes to start and
  loads packages without the globals a config sets up.
- Removing what earlier runs loaded from Node's cache: it can hand the process around the build an
  empty module or a second instance.
- Core reading bundler options itself: it breaks build-tool agnosticism.
- Adapters owning the cache: every adapter would duplicate the key and the persistence.
- An adapter passing a cache object (`NFAdapterOptions.cache`): normalize copied it and the first
  build after `init` is full, so only its folder ever reached core.
- Adapter caches inside `<cacheRoot>/<name>`: core purges that folder on its own version, the
  wrong trigger for a compiler cache.
- Caching the shared records and replaying them on a hit: every field only `remoteEntry.json`
  reads had to join the key, or a hit published stale metadata; an edit to one rebuilt the bundle.
- Dev names from the whole normalized config: renamed on edits the bundle never reads, and a hit
  disagreed with a fresh build.

## Limits

- Two configs with one `name` in one workspace share a cache folder. Built one after the other, each
  misses the other's entries and rebuilds; built at the same time, as two builds of one config can
  be too, one can delete the bundle folder the other is using, which fails with "Cached artifact …
  is missing" or with "NFBuildAdapter.build returned … missing from outdir", though the adapter did
  nothing wrong. That `name` is unique is documented, not checked; names that differ only in
  punctuation (`my-app`, `my_app`) share a folder too. A dev server that calls `init` again has the
  same problem (see [Build adapter](build-adapter.md), Limits).
- The cache is per project, so apps in one monorepo that share the same packages each keep and
  copy their own identical bundles.
- A dependency the bundle inlines that is edited in place under one version, such as a patched or an
  npm-linked one, keeps its hit, as does a patched shared package. Delete the cache folder.
- A full build sees a change in a linked package only by its newest modification time, so when a file
  was deleted, or changed with its time kept, it can reuse the cached bundle. A rebuild rebuilds the
  packages its `modifiedFiles` name, but the first build after a failed `fb.build()` is a full one,
  also with a list. Save a file in the package, or delete the cache folder.
- Two npm aliases of one package that swap versions keep the hit. Delete the cache folder.
- A package a bundle inlines that no package.json on the walk declares, or only one behind a name
  the walk stops at, is not seen, so its upgrade keeps the hit. Delete the cache folder.
- The `cacheRoot` guard corrects letter case but compares a symlinked `cacheRoot` as spelled, so
  a link to the workspace root or above passes it.
- A custom entry edited in place keeps its hit: its file is keyed by path, `esm` and `version`
  only, and has no content signal. Bump its `version`, or delete the cache folder.
- A CommonJS package can keep its old export names while the process runs: when an inner file moved,
  a dependency's `main`, `exports` or link changed, an ES module it requires changed, the process
  itself already held the module, or a file throws when it is evaluated twice. If the load fails, a
  restart is enough. In two cases the bundle is cached, so restart and delete the cache folder: the
  old files still load, which core does not notice, or the load fails for an entry whose own file
  moved too, so core has no earlier names for it and may publish it as default-only.
- A package that re-exports a changed linked one keeps its old names, also after a restart: its own
  key did not change. Delete the cache folder.
- A package that catches the failure of an inner file which loads only once per process publishes
  fewer names in a later run. Core sees no failure, so it does not warn and caches the bundle.
- Under Node's `--preserve-symlinks`, core still loads a linked package from its real folder. A
  dependency that is only found from the link is then missing, and the package is default-only.
- A package that a later run is the first to load is tied to that run's copy of its dependencies, so
  a process that then requires it can get a second instance of one. A module the process already
  holds can also pick up the run's copy, when a package calls into it while loading. An ES module
  that a package newly requires can get an empty import of a package core loaded before, until a
  restart.
- Every run evaluates what it loads again, so what a package registers on the process, such as an
  exit handler, adds up until a restart.

Enforced by: `src/lib/core/build/bundle-shared.spec.ts`, `src/lib/utils/fresh-require.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`,
`src/lib/core/build/assemble-federation-info.spec.ts`,
`src/lib/core/cache/federation-cache.spec.ts`,
`src/lib/core/build/rebuild-affected-shared.spec.ts`,
`src/lib/core/build/build-for-federation-chunks.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/core/cache/cache-persistence.spec.ts`, `src/lib/core/cache/cache-validity.spec.ts`
Issues: core#103, core#113, core#152, core#154, core#179, core#190
History: folder named after `projectName` or `name`, `'shell'` when both are empty, cache off with
`cacheExternalArtifacts: false` → 5.0 folder named after `name` only, a missing `name` throws, no
switch → 5.0 core creates the cache, the adapter passes `cacheRoot` → 5.0 each package's
`package.json` joins the key, and leaves the config state the dev file names hash → 5.0 a
package outside every `node_modules` is keyed on its content without being a symlink, so a
placed one is too. A key with no installed version fell back to its declared version, and the
record's `version` was covered by the installed one → 5.0 no fallback; the record's `version`
joins the key, since an override can set it apart → 5.0 a cache entry holds entry files per
package instead of records (cache layout 5); the key is one tuple per package instead of one
segment per entry point, and the six publish-only fields leave it → 5.0 a dev entry is
`<bundle>.dev` instead of `<bundle>-dev`, which a pool named `dev` could also spell → 5.0 a
bundle name ends in a hash of the exact name, so each package's entry is its own (cache layout 6)
→ 5.0 dev names hash the cache key instead of the whole config → 5.0 the bundle name hashes the
bundle's identity, the platform included, instead of carrying the platform as a prefix; the
layout stays 6, as every name moves once (D74) → 5.0 cached bundles import their chunks
relatively, or by bare stem with `chunkFiles.relative: false`, instead of under the chunk import
prefix, and the metadata lists the bundle's chunks (cache layout 7) → 5.0 the metadata records the
installed dependencies a bundle can inline, checked on every hit (cache layout 8) → 5.0 for a
bundle core loaded for its names, that record goes past the names kept bare (cache layout 9)
Related: [Shared packages](shared-packages.md) (versions), [Build adapter](build-adapter.md),
[Output files](output-files.md), [File watcher](file-watcher.md)
