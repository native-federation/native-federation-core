# Shared cache

[Docs](../README.md) › Architecture

## Rules

- Each shared bundle is cached on disk per project (the code calls this the externals cache), in a
  folder of its own, and copied into the output directory on a hit.
- The key covers the shared packages and their resolved versions, the core version, the relevant
  config and flags, and an identity the adapter declares (`externalsCacheKey`).
- A hit is also checked against what the bundle can have inlined, which the key does not hold:
  - the current plan, so a package that has since become external is not left inlined in a cached
    bundle;
  - the installed dependencies, so an upgraded one does not stay inlined at its old version. Core
    walks from the bundle's packages through the dependencies each package.json declares, stops at
    a name the bundle keeps external, and compares which version each package gets with what the
    entry recorded. Every run resolves them again, because pnpm can leave the old version on disk.
    The record holds no path, so a moved workspace or a reinstall of the same tree still hits. An
    unreadable package.json is recorded by its content.
- When in doubt, the cache misses. An entry with unreadable metadata or a missing file is a miss
  too.
- npm-linked packages are also keyed on their content.
- A bundle holding several packages (the combined bundle, a `build: 'pool'` bundle) is one cache
  entry: a change to any of its packages, or to which packages it holds, misses it for all of
  them.
- A hit runs no build, so data an adapter needs from that build is stored with the cache entry
  (`cacheData`).
- A shared run replaces the previous results only when every shared bundle has finished. A failed
  run keeps the last complete set, and the next build redoes every shared bundle.
- Deleting the cache folder is always safe.

## Why

- Bundling shared packages is the slowest part of a build, and its inputs rarely change. A cache
  that serves stale bytes is worse than none: the import map would serve code that does not match
  its version, or keep a package inlined after it has become shared.
- The adapter produces the bytes, so only the adapter knows which of its options change them.
- An edit to an npm-linked package does not change its version, so the version alone cannot
  invalidate it.

## Rejected

- Core reading bundler options itself: it breaks build-tool agnosticism.
- Adapters owning the cache: every adapter would duplicate the key and the persistence.

## Limits

- The cache is per project, so apps in one monorepo that share the same packages each keep and
  copy their own identical bundles.
- Two builds of one project at the same time can delete files the other is using, which fails the
  build.
- A dependency the bundle inlines that is edited in place under one version, such as a patched or an
  npm-linked one, keeps its hit, as does a patched shared package. Delete the cache folder.
- With several copies of one version installed, a move between those copies keeps the hit: two that
  swap what they get, or a dedupe that only changes how many there are. Delete the cache folder.
- A package a bundle inlines that no package.json on the walk declares, or only one behind an
  external, is not seen, so its upgrade keeps the hit. Delete the cache folder.
- A shared entry whose `packageInfo` names a file outside the installed package is not walked from
  that file, so an upgraded dependency it inlines keeps the hit. Delete the cache folder.

Enforced by: `src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/cache/cache-validity.spec.ts`, `src/lib/core/cache/federation-cache.spec.ts`,
`src/lib/core/build/rebuild-affected-externals.spec.ts`
Issues: core#103, core#113, core#152, core#154, core#179, core#190
Related: [Shared packages](shared-packages.md) (versions), [Build adapter](build-adapter.md),
[Output files](output-files.md), [File watcher](file-watcher.md)
