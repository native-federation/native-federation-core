# File watcher

[Docs](../README.md) › Architecture

## Rules

- Core provides a watcher (`createNfWatcher`) that adapters can use to drive rebuilds. It
  reports changes both as a callback and as a set the adapter reads and clears. A host that
  already owns a watcher can inject it; an injected watcher must survive file replacement itself.
- Core provides what to watch: `fb.inputs`, the inputs each mapping and exposed bundle's latest
  build reported (see [Build adapter](build-adapter.md)), and the source folders of the mappings;
  the adapter's builder passes them to `syncNfFileWatcher`, which takes plain paths. Files are
  watched through their directory, so a save that replaces the file is still seen.
- A tracked file keeps its own directory watch, even under a folder that is watched recursively.
  Only a polled watch may stand in for it.
- A mapping or exposed bundle that reports no `inputs` in a dev build warns, once per bundle per
  `init`: its saves would go unnoticed. `dev` stands in for watch mode, as core has no watch
  flag.
- The watch identity of a shared package is the package: a save under its folder rebuilds the
  bundle that holds it, whichever of its entry points the file belongs to.
- Shared packages outside every `node_modules` (npm-linked, or placed with `packageJson`) are
  polled. Core lists them (`linkedSharedDirs`) whatever the adapter's options; the adapter decides
  whether to watch them and prints any hint about the ones it leaves unwatched, since only it knows
  the name of its own option.
- A replayed event is dropped only when the file is provably unchanged. Every ambiguous case is
  delivered.
- A watch that fails to open is reported, not swallowed.

## Why

- In watch mode a missed change is silent: the dev server keeps serving the last bundle until it
  is restarted, and a library that never reloads looks broken.
- Native file watching fails in the ways that matter here. Editors that save by replacing the file
  defeat per-file watches, npm-linked packages are rebuilt by replacing whole folders, and some
  platforms replay events for unchanged files, which keeps a rebuild loop busy. None of this is
  framework-specific, so every adapter would otherwise solve it again.
- A spurious rebuild is cheaper than a lost edit, so ambiguity resolves toward delivery.
- A bundler cache is no list of inputs: one that keeps its inputs somewhere other than its keys
  left the watch set empty, and the dev server served stale bundles until restart
  (angular-adapter#94). The adapter that built the bundle knows what it read.
- A recursive watch does not cover the files under it. Node holds a watch per entry in recursive
  mode, so a save that replaces a file silences that file for good while new files keep arriving
  (measured on Node 24, Linux). A watch on the file's own folder keeps reporting it. The overlap
  this leaves, two watches reporting one save, arrives in one event-loop turn, as do the several
  events one write emits. A report in the same turn that finds the file as the last delivered one
  left it is dropped, so a save reaches `onChange` once, also with `debounceMs: 0`. Turning
  `dedupeReplays` off turns this off too.

## Rejected

- `syncNfFileWatcher` reading a bundler cache by its `keys()` (`WatchSources`): see Why.
- Core gating linked-dep watching on a run option and hinting at it: the hint named an adapter
  option core cannot know, and only the adapter's watch loop acted on the flag.
- Running an injected watcher and core's own side by side: it adds API and catches nothing core's
  own watcher misses.

- Letting a recursive folder watch replace the watches of tracked files under it:
  one rebuild worked, then the file went silent after the first replacing save.

## Limits

- Watching a mapping's source folder recursively (`sharedMappingDirs`) has the same gap: its files
  go quiet after their first replacing save. Pass the mapping files as inputs too, or poll.

- Events the platform itself drops, for example under heavy churn, are not recovered.

Enforced by: `src/lib/utils/file-watcher.spec.ts`, `src/lib/utils/io/node-io-adapter.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/cache/federation-cache.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`
Issues: core#182, core#225, angular-adapter#94
History: the adapter fed its bundler cache → 5.0 the watcher follows `fb.inputs`. Linked dirs:
symlinked packages outside `node_modules` → 5.0 every package outside it, placed ones included.
Affected shared keys: per entry point → 5.0 per package
Related: [Shared cache](shared-cache.md) (linked packages), [Shared mappings](shared-mappings.md)
