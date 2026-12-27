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
- A watch rebuild builds only the islands a change reaches. Each mapping bundle and the exposed
  bundle is an island (shared bundles follow the package rule above). Every island collects the
  files changed since its last successful build (its pending files, which become its
  `modifiedFiles`), and a rebuild builds it when:
  - **direct**: a pending file is in its last `inputs`, to which core adds the nearest
    `package.json` at or above each input's folder, inside the workspace;
  - **flip**: one of its recorded [decisions](../glossary.md), re-asked quietly in this run's
    session before the first build, answers differently; the importer joins its `modifiedFiles`;
  - **unfinished**: a run selected it and it has not built successfully since;
  - **nearby**: a pending file was created in its neighbourhood (one of its inputs or decision
    targets is under the file's folder, or the folder of one of its entry files, mapping or
    exposed, holds the file), or a deleted pending path held one of its inputs.
- A pending file is classified by kind first: deleted (gone from disk), created (core's watcher
  saw it appear; without the watcher, no island read it, or core marked it) or edited. An edited
  file reaches only the islands that read it; a created one reaches those and its neighbourhood,
  even when an island read it.
- Core's watcher tells an edit from a create: it lists its watched folders at the first `fb.build`
  that takes it, a folder added later at once, and a new folder on its first event. An event for
  a listed path is an edit, an atomic save onto one included; any other existing path is a create,
  the new folder itself included, and a deletion drops the path and every listed path under it.
  The adapter passes the watcher to `fb.build({ modifiedFiles, watcher })`: a run takes the
  creates seen so far, and only a successful one forgets them: those its `modifiedFiles` name,
  and after a full build, every one not at or under a path still in the watcher's debounce window
  when the run started.
  For a path it never saw, or for one changed before the listing, a file no island read counts as
  created.
- Without a watcher a file no island read counts as created, and so does the next report of a file
  core has marked: one an island's record names that is gone from disk when a run starts, or one a
  bundle read that core had neither read nor been told of, with a ctime not before the start of the
  last run that completed (of this run, when it is a full build). A full build first
  forgets what core knew of every file. A run that selects clears the mark of the files its
  `modifiedFiles` name, unless they are gone.
- Every path is compared in one spelling: its folder's real path through the nearest existing
  ancestor, case-folded.
- Core's own files are never pending: anything under its cache folder (`<cacheRoot>/<name>`), and
  exactly the files it wrote (every listed output file, `remoteEntry.json`, `importmap.json`,
  `nf-graph.json`) or removed in the last two runs (the bundler's names of the files it renamed; a
  watcher may report the delete a run late), in that one spelling.
  Never the whole output folder: a source may live under it.
- A build without `modifiedFiles` is a full build, and so is the next one until one succeeds. An
  empty `modifiedFiles` means nothing changed: it builds only what an earlier run left, or what an
  answer that differs selects. Until a full build has rebuilt an island, its `inputs` and files stay
  on record, so a failed one leaves `fb.inputs` and `fb.outputFiles` whole; its decisions go at once.
- Every island rebuilds when the mapping table (each specifier and the entry file it resolves to)
  differs from the one the last selection saw.
- A skipped island keeps its record (`inputs`, files, decisions, and the exposed bundle's
  records), its files on disk and its entry files. Its next build gets every file changed since
  its last successful build.
- A successful build replaces the decisions of every importer it asked the resolver about, keeps
  those of the importers it did not ask about, and drops those of importers no longer in its
  `inputs`, and of importers it was told were edited (in its `modifiedFiles` because a run
  reported them, not only because a decision flipped) that asked nothing; a full build replaces
  them all. Importers are matched in the one spelling.
- An importer whose decisions were dropped because it left the `inputs` joins the `modifiedFiles` of
  the bundle's next build, and so does one that got other answers in a failed or aborted build than
  core has on record. Neither selects a bundle.
- A replayed event is dropped only when the file is provably unchanged. Every ambiguous case is
  delivered.
- A watch that fails to open is reported, not swallowed.

## Why

- Every island is built and swapped at runtime on its own, so each must already work against any
  compatible build of the others. A plain `import … from '@org/b'` is bare and never a rebuild
  reason: whatever rebuilding A would fix after B changes (template metadata, a const enum, a
  removed export) breaks on a runtime swap too. Inside core, the only thing that couples two
  islands is the resolver's answer to a deep relative import into another package: rewrite it, or
  inline the file ([Mapping imports](mapping-imports.md)).
- A decision depends on the disk and the mapping table only, so re-asking it in a fresh session
  tells whether the bundle that asked would now build differently. A bundler may skip its resolve
  hook for a file it did not rebuild, told of it or not, so an importer's decisions are replaced
  only when the build asked about it, and the flip names the importer in `modifiedFiles` so the
  bundler asks again. The re-ask is quiet: only a bundler's own call warns.
- A bundler that caches resolutions may still hold an answer core has no record of, so core could not
  tell it when that answer changes. Naming the importer makes the bundler ask again when it next
  reads the file.
- An island selects against its own pending files, so a run that stopped before selecting, or
  skipped the island, still reaches it at its next run.
- The table key is stored as soon as a run selects: an island a failed run built answered from that
  table, so the run that restores the old one must rebuild it too.
- A created file can change what an existing import resolves to (a `foo.ts` beside `foo/index.ts`,
  a glob match) without touching any input or decision, hence the neighbourhood.
- An edit is told from a create when the event arrives: by the run, a new file and an edited one
  look alike on disk. A run forgets only the creates it took and was told of, or after a full
  build, those no longer waiting out the debounce: an adapter may `clear()` the watcher before it
  builds, so its dirty set cannot tell what was delivered. One that arrives during the run or still waits out the
  debounce, or a path deleted and created again, still counts at the next; a failed run forgets
  none. A folder in `modifiedFiles` names only itself: a file created under it may still wait.
- Without a watcher, an island that read a new file does not prove that the others saw it: one built
  before it in the same run, or skipped by that run, still holds what the file shadows. The event
  may lag a run by the adapter's debounce, and a run may stop before it reads the file, hence the
  start of the last completed run. The ctime, since a copy or a move can keep an old mtime. Deletes
  are looked up on disk, since a run may hear of the folder only, or stop before it selects.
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
- Rebuilding the importers of an edited library (a closure over plain imports, or a folder edge):
  an internal edit rebuilt every library that imports it, while a plain import never couples
  two islands.
- Recording each decision's read set: the session builds one program over every mapping, so a
  decision can flip through a file it never named, and a provider cannot report reads without
  leaking TypeScript into core.
- Scanning importers before the build instead of recording decisions: a compiler can synthesize
  deep imports only in its output, which no source scan finds.
- Attributing decisions to bundles through their `inputs`: a decision under a symlinked folder
  matches no bundle. Each bundle gets a resolver of its own instead.
- Replacing a bundle's decisions on each build: a bundler that skips its hook for an unchanged
  file would drop a decision, and core cannot see that.
- Replacing the decisions of every importer a build was told of: a bundler that skips its hook for
  a file only a flip put in `modifiedFiles` would drop a decision too, and its flip would not
  recur.
- One list of the files no selection had looked at yet beside each island's pending files: the
  pending files already hold them.
- The exposed bundle always rebuilding: it is an island like the others.
- Keeping the decisions of an importer that left its bundle: they are re-asked on every save, and
  selection needs exceptions so that a file no bundle reads does not rebuild one.
- Reading an empty `modifiedFiles` as "unknown": an adapter could not say that nothing changed, and
  when that build failed, the next one no longer knew that something could have.

## Limits

- Author coupling is not tracked: what a compiler reads from another island at compile time
  (Angular template metadata, input names, NgModule export scope, inheritance, re-export
  elision), const enums and declaration files, and type errors in a skipped dependant stay stale
  until the dependant is saved, or after a restart.
- A bundler that caches resolutions and skips its hook for a file in `modifiedFiles` keeps an old
  rewrite. When only a flip put the file there, the flip recurs on every save, so it is visible;
  when a run reported the file edited, its decisions are dropped and the rewrite stays stale.
- A bundler that caches resolutions per import rather than per file can keep an old one: when a build
  asks about one import of a file, core replaces its answers to all of them.
- A file a bundle read but did not list in `inputs` leaves its output stale; so does an unlisted
  tsconfig.
- Files read only at setup or `init` (`.browserslistrc`, the federation config, a folder key's
  resolved entry file) and `paths` edits need a new `init`.
- A file created in a shared parent folder selects every island below it, and without core's
  watcher every save of an unread file does too.
- Without core's watcher, a file moved in with its folder keeps its ctime, so when a bundle reads it
  in the same run and the adapter reports the file but not the folder, it counts as an edit. So
  does a new file on a disk whose clock runs behind.
- Without core's watcher, a file saved during a full build before any bundle has read it counts as
  created at its next report, once. So does a file first read after a series of failed or aborted
  runs, if it changed since the last run that completed: one save then rebuilds more bundles than it
  needs.
- Without core's watcher, a file deleted and restored before another run starts counts as an edit;
  so does one no bundle had read yet, when no run was told of the delete.
- Without core's watcher, a file created before a run that neither reads it nor is told of it (one
  with an empty `modifiedFiles`, for example) counts as an edit when a bundle reads it in a later
  run and it is reported only after that. The bundles built before it keep what the file shadows.
- A bundler that caches by the spelling it read, not the one reported (a path through a
  symlinked folder), keeps the old text: core passes the reported spelling on.
- A symlink retarget of a path never recorded is not seen.
- Once any decision is recorded, every save re-asks them all: about one analysis program over
  the mappings per save, which a run that asks the resolver pays anyway.
- A nested `package.json` (a `{ "type": "module" }` in a subfolder) hides the package root's from
  the nearest lookup, so an `exports` edit at the root needs another save.
- Core's watcher lists its folders once, at the first build that takes it: typically 30-70 ms,
  about 2 s for 61k entries.
- A bundle that is rarely selected keeps every file changed since its last build in
  `pendingFiles`, so the list grows until it builds.
- Core's checks are necessary, not sufficient.
- Watching a mapping's source folder recursively (`sharedMappingDirs`) has the same gap: its files
  go quiet after their first replacing save. Pass the mapping files as inputs too, or poll.

- Events the platform itself drops, for example under heavy churn, are not recovered.

Enforced by: `src/lib/utils/file-watcher.spec.ts`, `src/lib/utils/io/node-io-adapter.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/cache/federation-cache.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`, `src/lib/core/build/select-islands.spec.ts`,
`src/lib/core/bundle-selection.spec.ts`, `src/lib/core/real-bundler.spec.ts`
Issues: core#182, core#225, angular-adapter#94
History: the adapter fed its bundler cache → 5.0 the watcher follows `fb.inputs`. Linked dirs:
symlinked packages outside `node_modules` → 5.0 every package outside it, placed ones included.
Affected shared keys: per entry point → 5.0 per package. Every save rebuilt every mapping bundle
→ 5.0 the islands a change reaches. Decisions kept for every importer a build did not ask about →
5.0 dropped too for an edited one that asked nothing, and the bundler told of one that left. Without a watcher, a file an island read was
always an edit → 5.0 a create when core marked it. An empty or missing
`modifiedFiles` rebuilt every island → 5.0 empty means nothing changed, missing means a full build
Related: [Shared cache](shared-cache.md) (linked packages), [Shared mappings](shared-mappings.md)
