# Shared cache

[Docs](../README.md) › Architecture

## Rules

### The folder

- Each shared bundle is cached on disk per project, in a folder of its own, and copied into the
  output directory on a hit. The project folder is named after the config's `name`, which must be
  set, contain a letter or digit, and be unique per workspace.
- Core creates and owns the cache. The adapter passes only the root folder, `cacheRoot`, resolved
  against `workspaceRoot`; core keeps its files under `<cacheRoot>/<name>` and may empty that
  folder: it does so when its minor version or the cache layout changes. Normalize therefore throws
  on a `cacheRoot` that is the workspace root or a folder above it. Core does not check a `cacheRoot`
  inside the workspace, so `<cacheRoot>/<name>` must not be a source folder.
- An adapter keeps its own caches outside `<cacheRoot>/<name>`, keyed by what changes their format:
  core's version is the wrong trigger for them.
- Deleting the cache folder is always safe. No switch turns the cache off.
- A cache entry holds the bundle's files, which of them are chunks (see [Chunks](chunks.md)), and the
  entry file of each specifier, per package; never a record or a chunk list of `remoteEntry.json`.
  Every build makes those from the config, the run's versions and the files, so a hit and a fresh
  build publish the same.
- A change to what a cache entry stores within one minor bumps the cache layout, which purges the
  whole folder once.
- A dev build's entry is `<bundle>.dev`; a bundle name never holds a `.`, so no other bundle's entry
  can share it.

### The key

- The key covers one tuple per package, plus the core version, `dev`, the bundle's `chunks`, the
  externals, and an identity the adapter declares (`sharedCacheKey`, which `federationBuilder.init`
  requires). A package's tuple holds its name, its entry points, its installed version, its pinned
  one, a custom entry's file and `esm`, the `package.json` it is read from, and its content signal.
  The installed version is empty for a custom entry and a package pinned through
  `requiredVersion: { version }` whose `package.json` has none; the pinned version then stands in for
  the bytes.
- Packages outside every `node_modules` (npm-linked, or placed with `packageJson`) are keyed on their
  content too, through that signal.
- A field only `remoteEntry.json` reads stays out of the key: the range, `singleton`,
  `strictVersion`, `shareScope`, `pool` and `preload`, so changing one hits. `pool` and the config's
  `platform` reach the bytes, but through the bundle name, which names the cache entry.
- A feature flag joins the key unless it cannot change a shared bundle: `strictImports` and
  `importGraph` only change what a build does after bundling.
- `chunkFiles` fields that differ from the defaults join it by name, since a cached bundle holds its
  chunks under their final names and its chunk imports as written.
- Every path that feeds a hash is workspace-relative and posix, in the key and in a dev name, so one
  workspace at two roots shares a key and gets the same file names.
- A bundle holding several packages (a `build: 'pool'` bundle) is one cache entry: a change to any of
  its packages, or to which packages it holds, misses it for all of them.
- In a dev build, a shared entry file's name hashes its version, its entry point, its content
  signal and the bundle's cache key, so a hit and a fresh build agree. A rebuild under an unchanged
  key, such as after an upgraded dependency, keeps the name with new bytes, so a dev server must
  revalidate dev files.

### What a hit is checked against

- When in doubt, the cache misses. An entry with unreadable metadata or a missing file is a miss
  too. A hit is also checked against what the bundle can have inlined, which the key does not hold:
  - the current plan, so a package the bundle now keeps bare (its `bareImports`) is not left
    inlined in a cached bundle;
  - the installed dependencies, so an upgraded one does not stay inlined at its old version.
- For the dependencies, core walks from the bundle's packages through what each package.json declares,
  stops at a name the bundle keeps bare, and compares which version each package gets with what the
  entry recorded. Every run resolves them again, because pnpm can leave the old version on disk.
  - The record tells copies of one version apart by number, so a dedupe is seen, and holds no path,
    so a moved workspace or a reinstall of the same tree still hits. An unreadable package.json is
    recorded by its content.
  - A custom entry is walked from the nearest package.json above its file that declares
    dependencies, within its installed package if it is in one. For a file of the workspace itself
    that can be the app's, so an upgrade of any app dependency that is not kept bare rebuilds the
    entry.
  - A bundle with a CommonJS package core loaded for its export names is walked past the names kept
    bare as well: loading it ran those too, and it can re-export them.
- A hit calls no adapter method, so an adapter that needs data from a bundle's build stores it itself,
  outside `<cacheRoot>/<name>`.

### A shared run

- A shared run replaces the previous results only when every shared bundle has finished. A failed
  run keeps the last complete set, and the next build redoes every shared bundle.
- Core learns a CommonJS package's export names by loading it in Node, which keeps a module for the
  life of the process. So each shared run loads it anew with what earlier runs loaded hidden, then
  puts Node's cache back, and the process around the build keeps the modules it has.
- When the current files of such a package do not load, core uses the names it read last, warns, and
  does not cache the bundle, so a new process reads them again. A package it has not read before is
  loaded with what Node still holds: if that works the bundle is not cached either, and if not the
  package is default-only and cached, as in a first run.

## Why

- Bundling shared packages is the slowest part of a build, and its inputs rarely change. A cache
  that serves stale bytes is worse than none: the import map would serve code that does not match
  its version, or keep a package inlined after it has become shared.
- The adapter produces the bytes, so only the adapter knows which of its options change them.
- An edit to an npm-linked package does not change its version, so the version alone cannot
  invalidate it.

## Rejected

- An adapter option naming the cache folder (4.x `projectName`) apart from the config's `name`: one
  build had two identities.
- A switch that turns the cache off (4.x `cacheExternalArtifacts`): the uncached path was a second
  build path to keep correct, and deleting the folder already fixes a wrong cache.
- Loading CommonJS packages in a child process: always current, but it costs processes to start and
  loads packages without the globals a config sets up.
- Removing what earlier runs loaded from Node's cache: it can hand the process around the build an
  empty module or a second instance.
- Core reading bundler options itself: it breaks build-tool agnosticism.
- Adapters owning the cache: every adapter would duplicate the key and the persistence.
- Caching the shared records and replaying them on a hit (4.x): every field only `remoteEntry.json`
  reads had to join the key, so an edit to one rebuilt the bundle.
- Hashing the whole config into dev names (4.x): they changed on edits the bundle never reads.

## Limits

- Two configs with one `name` in one workspace share a cache folder. Built one after the other, each
  misses the other's entries and rebuilds. Built at the same time, as two builds of one config can be
  too, one can delete the bundle folder the other is using, which fails with "Cached artifact …
  is missing" or with "NFBuildAdapter.build returned … missing from outdir", though the adapter did
  nothing wrong. Core does not check that `name` is unique; names that differ only in punctuation
  (`my-app`, `my_app`) share a folder too. A dev server that calls `init` again has the same problem
  (see [Build adapter](build-adapter.md), Limits).
- The cache is per project, so apps in one monorepo that share the same packages each keep and
  copy their own identical bundles.
- These changes keep a stale hit; delete the cache folder:
  - a dependency the bundle inlines, or a shared package, patched or edited in place under one
    version;
  - two npm aliases of one package that swap versions;
  - an upgrade of an inlined package that no package.json on the walk declares, or only one behind a
    name the walk stops at;
  - a custom entry edited in place, whose file is keyed by path, `esm` and `version` only (raising
    its `version` works too);
  - a changed linked package that another shared package re-exports: that package keeps its old
    export names, also after a restart.
- A full build sees a change in a linked package only by its newest modification time, so when a file
  was deleted, or changed with its time kept, it can reuse the cached bundle. A rebuild does rebuild
  the packages its `modifiedFiles` name, but after a failed full build the next one is full too, also
  with a list. Save a file in the package, or delete the cache folder.
- The `cacheRoot` guard corrects letter case but compares a symlinked `cacheRoot` as spelled, so
  a link to the workspace root or above passes it.
- A CommonJS package can keep its old export names while the process runs: when an inner file moved,
  a dependency's `main`, `exports` or link changed, an ES module it requires changed, the process
  itself already held the module, or a file throws when it is evaluated twice. If the load fails, a
  restart is enough. In two cases the bundle is cached, so restart and delete the cache folder: the
  old files still load, which core does not notice, or the load fails for an entry whose own file
  moved too, so core has no earlier names for it and may publish it as default-only.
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
`src/lib/core/build/build-for-federation-chunks.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/core/cache/cache-persistence.spec.ts`, `src/lib/core/cache/cache-validity.spec.ts`
Issues: core#103, core#113, core#152, core#154, core#179, core#190
History: 4.x folder `'shell'` when neither `projectName` nor `name` is set → 5.0 a missing `name`
throws. 4.x the adapter creates the cache → 5.0 it passes `cacheRoot`. 4.x stores an adapter's
`cacheData` with the entry → 5.0 the adapter keeps its own
Related: [Shared packages](shared-packages.md) (versions), [Build adapter](build-adapter.md),
[Output files](output-files.md), [File watcher](file-watcher.md)
