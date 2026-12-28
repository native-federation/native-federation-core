# File watcher

[Docs](../README.md) › Architecture

## Rules

### What is watched

- Core provides a watcher (`createNfWatcher`) that adapters can use to drive rebuilds. It
  reports changes both as a callback and as a set the adapter reads and clears. A host that
  already owns a watcher can inject it; an injected watcher must survive file replacement itself.
- Core provides what to watch: `fb.inputs`, the inputs each mapping and exposed bundle's latest
  build reported (see [Build adapter](build-adapter.md)), and the source folders of the mappings
  (`sharedMappingDirs`). The adapter passes the inputs to `syncNfFileWatcher`. Files are watched
  through their directory, so a save that replaces the file is still seen.
- A tracked file keeps its own directory watch, even under a folder that is watched recursively.
  Only a polled watch may stand in for it.
- A mapping or exposed bundle that reports no `inputs` in a dev build warns, once per bundle per
  `init`: its saves would go unnoticed. `dev` stands in for watch mode, as core has no watch
  flag.
- Shared packages outside every `node_modules` (npm-linked, or placed with `packageJson`) are
  polled. Core lists them (`linkedSharedDirs`); the adapter decides whether to watch them and prints
  any hint about the ones it leaves unwatched, since only it knows the name of its own option.
- A replayed event is dropped only when the file is provably unchanged. Every ambiguous case is
  delivered.
- A native watch ends with its folder, so core opens it again when the folder is replaced (an injected
  `watch` included). Every `pollIntervalMs` it compares the folder at each path (inode and birth
  time, through a symlink) with the one it opened. It closes every watch whose folder was replaced,
  then opens them all, then reports every file in the new folder and every listed one that is gone.
  For a folder watched only for tracked files, it reports just those.
- The watch of a folder that is gone closes at the next check, which reports its listed files once,
  and opens once the folder is back. The watcher keeps the process alive until `close()`.
- A watch that fails is reported, not swallowed: the first failure warns. A native one that fails
  after it opened, or cannot be opened, is tried at every check; only a folder passed to `addPaths`
  that cannot be opened then waits for the next `addPaths`.

### What a rebuild builds

- A build without `modifiedFiles` is a full build, and so is the next one until one succeeds. An
  empty `modifiedFiles` means nothing changed: it builds only what an earlier run left, or what an
  answer that differs selects.
- A save under a shared package's folder rebuilds the bundle that holds the package, whichever of its
  entry points the file belongs to.
- Each mapping bundle and the exposed bundle is an island, and a watch rebuild builds only the
  islands a change reaches. Every island collects the files changed since its last successful build
  (its pending files, which become its `modifiedFiles`), and a rebuild builds it when:
  - **direct**: a pending file is in its last `inputs`, to which core adds the nearest
    `package.json` at or above each input's folder, inside the workspace;
  - **flip**: one of its recorded [decisions](../glossary.md), re-asked quietly in this run's
    session before the first build, answers differently; the importer joins its `modifiedFiles`;
  - **unfinished**: a run selected it and it has not built successfully since;
  - **nearby**: a pending file was created in its neighbourhood (one of its inputs or decision
    targets is under the file's folder, or the folder of one of its entry files, mapping or
    exposed, holds the file), or a deleted pending path held one of its inputs.
- Every island rebuilds when the mapping table (each specifier and the entry file it resolves to)
  differs from the one the last selection saw.
- A skipped island keeps its record (`inputs`, files, decisions, and the exposed bundle's
  records), its files on disk and its entry files. During a full build too, an island's `inputs` and
  files stay on record until it is rebuilt, so a failed one leaves `fb.inputs` and `fb.outputFiles`
  whole; its decisions go at once.
- Every path is compared in one spelling: its folder's real path through the nearest existing
  ancestor, case-folded.
- Core's own files are never pending: anything under its cache folder (`<cacheRoot>/<name>`), and
  exactly the files it wrote (every listed output file, `remoteEntry.json`, `importmap.json`,
  `nf-graph.json`) or removed in the last two runs (the bundler's names of the files it renamed; a
  watcher may report the delete a run late). Never the whole output folder: a source may live under
  it.

### Edited, created or deleted

- A pending file is classified first: deleted (gone from disk), created or edited. An edited file
  reaches only the islands that read it; a created one reaches those and its neighbourhood.
- Core's watcher tells an edit from a create. It lists its watched folders at the first `fb.build`
  that takes it, a folder added later at once, and a new folder on its first event. An event for
  a listed path is an edit, an atomic save onto one included; any other existing path is a create,
  the new folder itself included, and a deletion drops the path and every listed path under it.
- The adapter passes the watcher to `fb.build({ modifiedFiles, watcher })`. A run takes the creates
  seen so far, and only a successful one forgets them: those its `modifiedFiles` name, and after a
  full build, every one not at or under a path still in the watcher's debounce window when the run
  started. A path the watcher never listed counts as created.
- Without a watcher, a file no island read counts as created.
- Without a watcher, so does the next report of a file core has marked: one an island's record names
  that is gone from disk when a run starts, or one a bundle read that core had neither read nor been
  told of, with a ctime not before the start of the last run that completed (of this run, when it is
  a full build). A full build first forgets what core knew of every file. A run that selects clears
  the mark of the files its `modifiedFiles` name, unless they are gone.

### Decisions

- A successful build replaces the decisions of every importer it asked the resolver about and keeps
  those of the importers it did not ask about. It drops those of importers no longer in its `inputs`,
  and of importers a run reported as edited that asked nothing. A full build replaces them all.
- An importer whose decisions were dropped because it left the `inputs` joins the `modifiedFiles` of
  the bundle's next build, and so does one that got other answers in a failed or aborted build than
  core has on record. Neither selects a bundle.

## Why

- Every island is built and swapped at runtime on its own, so each must already work against any
  compatible build of the others. A plain `import … from '@org/b'` is bare and never a rebuild
  reason: whatever rebuilding A would fix after B changes (template metadata, a const enum, a
  removed export) breaks on a runtime swap too. Inside core, the only thing that couples two
  islands is the resolver's answer to a deep relative import into another package: rewrite it, or
  inline the file ([Mapping imports](mapping-imports.md)).
- A decision depends on the disk and the mapping table only, so re-asking it in a fresh session
  tells whether the bundle that asked would now build differently. The re-ask is quiet: only a
  bundler's own call warns.
- A bundler may skip its resolve hook for a file it did not rebuild, told of it or not, so an
  importer's decisions are replaced only when the build asked about it. That is also why core keeps
  apart the files only a flip put in `modifiedFiles`: dropping the decisions of one that asked
  nothing would lose the flip. The flip names the importer so the bundler asks again.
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
  look alike on disk. A run forgets only the creates it was told of, or after a full build those no
  longer waiting out the debounce, because an adapter may `clear()` the watcher before it builds, so
  its dirty set cannot tell what was delivered. A folder in `modifiedFiles` names only itself: a file
  created under it may still wait.
- Without a watcher, an island that read a new file does not prove that the others saw it: one built
  before it in the same run, or skipped by that run, still holds what the file shadows. The event
  may lag a run by the adapter's debounce, and a run may stop before it reads the file, hence the
  start of the last completed run. The ctime, since a copy or a move can keep an old mtime. Deletes
  are looked up on disk, since a run may hear of the folder only, or stop before it selects.
- In watch mode a missed change is silent: the dev server keeps serving the last bundle until it
  is restarted. A spurious rebuild is cheaper than a lost edit, so ambiguity resolves toward
  delivery.
- Native file watching fails in the ways that matter here. Editors that save by replacing the file
  defeat per-file watches, npm-linked packages are rebuilt by replacing whole folders, and some
  platforms replay events for unchanged files, which keeps a rebuild loop busy. None of this is
  framework-specific, so every adapter would otherwise solve it again.
- A recursive watch does not cover the files under it. Node holds a watch per entry in recursive
  mode, so a save that replaces a file silences that file for good while new files keep arriving
  (measured on Node 24, Linux). A watch on the file's own folder keeps reporting it.
- A replaced folder reports every file, not the folder or the tracked files only: a run may have read
  one while it was still being written, and an adapter reads again only what is reported. The files
  that are gone are reported too, or one that comes back would count as an edit.
- All replaced watches close before one opens, since an injected watch may share a handle between
  them. A gone folder's watch closes because Windows can report the deletion without end. Closing
  drops the events that wait after a busy event loop, so it happens a turn after the check. The
  deletion is reported all the same, as an event may come later than that.
- That overlap makes two watches report one save, and one write emits several events, all in one
  event-loop turn. A report in the same turn that finds the file as the last delivered one left it is
  dropped, so a save reaches `onChange` once, also with `debounceMs: 0`. Turning `dedupeReplays` off
  turns this off too.

## Rejected

- Reading the inputs from a bundler cache's `keys()` (4.x): one that keeps its inputs somewhere else
  left the watch set empty, and the dev server served stale bundles until restart
  (angular-adapter#94). The adapter that built the bundle knows what it read.
- Running an injected watcher and core's own side by side: it adds API and catches nothing core's
  own watcher misses.
- Polling the folders of built libraries: it misses a source folder that is replaced, and core would
  have to be told which folders are built. Polling everything costs far more CPU while idle.
- Only warning that a folder was replaced: it needs the same check.
- Waiting until a replaced folder is quiet before reporting it: `debounceMs` does that.
- Rebuilding the importers of an edited library: an internal edit would rebuild every library that
  imports it, while a plain import never couples two islands.
- Recording each decision's read set, to re-ask fewer: the session builds one program over every
  mapping, so a decision can flip through a file it never named, and an analyzer cannot report reads
  without leaking its compiler into core.
- Scanning importers before the build instead of recording decisions: a compiler can synthesize
  deep imports only in its output, which no source scan finds.
- One resolver for all bundles, with decisions attributed through their `inputs`: a decision under a
  symlinked folder matches no bundle.
- Keeping the decisions of an importer that left its bundle: they are re-asked on every save, and
  a file no bundle reads could then rebuild one.
- Reading an empty `modifiedFiles` as "unknown" (4.x): an adapter could not say that nothing changed.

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
- A bundler that caches by the spelling it read, not the one reported (a path through a
  symlinked folder), keeps the old text: core passes the reported spelling on.
- A file a bundle read but did not list in `inputs` leaves its output stale; so does an unlisted
  tsconfig.
- Files read only at setup or `init` (`.browserslistrc`, the federation config, a folder key's
  resolved entry file) and `paths` edits need a new `init`.
- A file created in a shared parent folder selects every island below it.
- Without core's watcher, an edit and a create are guessed apart:
  - Every save of a file no bundle read counts as created. So does, once, one saved during a full
    build before a bundle read it, or first read after failed or aborted runs if it changed since the
    last run that completed. The save then rebuilds more bundles than it needs.
  - These creates count as edits, so bundles that did not read the file can keep what it shadows: a
    file moved in with its folder, when a bundle reads it in the same run and only the file is
    reported; a new file on a disk whose clock runs behind; a file deleted and restored before
    another run starts, or that no bundle had read yet when no run was told of the delete; and a
    file created before a run that neither reads it nor is told of it, read in a later run and
    reported only after that.
- A symlink retarget of a path never recorded is not seen.
- Once any decision is recorded, every save re-asks them all: about one analysis program over
  the mappings per save, which a run that asks the resolver pays anyway.
- A nested `package.json` (a `{ "type": "module" }` in a subfolder) hides the package root's from
  the nearest lookup, so an `exports` edit at the root needs another save.
- Core's watcher lists its folders once, at the first build that takes it: typically 30-70 ms,
  about 2 s for 61k entries.
- A bundle that is rarely selected keeps every file changed since its last build in
  `pendingFiles`, so the list grows until it builds.
- In a mapping's source folder watched natively (`sharedMappingDirs`), a file goes quiet after its
  first replacing save, unless the adapter passes it as an input too, as it does with `fb.inputs`.
- An injected `watch` that shares state between watches can stay quiet on a replaced folder after core
  opens it again. Seen when the folder also lies under one watched recursively and was replaced
  without a pause.
- Only a watched folder is compared, not those under it: after a nested folder is replaced, Node can
  miss a new file in it. A tracked file is not missed.
- On a drive without stable inodes every check takes the folders for replaced. `dedupeReplays` drops
  unchanged files, except those saved within `replayGraceMs`: these are reported at every check.
- Without birth times, a folder replaced between two checks that gets the old inode is missed. Where
  Node gives the ctime as birth time, adding a file to a folder reports all its files again.
- A recursively watched folder that is moved away and back within one interval goes quiet.
- One library build can cause two rebuilds: Node reports the deletion, the check the new folder. A
  `debounceMs` above `pollIntervalMs` joins them.
- A watch that opens and fails each time is opened, and its folder listed, at every check: about 12%
  of a core for 5,000 files. It warns once.
- An error that Node throws inside its own recursive watch still ends the process: on 22.0.0 when a
  file is deleted, on some 24 and 26 releases when a folder becomes a file or cannot be read.
- Events the platform itself drops, for example under heavy churn, are not recovered.

Enforced by: `src/lib/utils/file-watcher.spec.ts`, `src/lib/utils/file-watcher-on-disk.spec.ts`,
`src/lib/utils/io/node-io-adapter.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/cache/federation-cache.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`, `src/lib/core/build/select-islands.spec.ts`,
`src/lib/core/bundle-selection.spec.ts`, `src/lib/core/real-bundler.spec.ts`
Issues: core#182, core#225, angular-adapter#94
History: 4.x every save rebuilds every mapping bundle and the exposed one → 5.0 the islands a change
reaches. 4.x polls symlinked packages outside `node_modules` → 5.0 every package outside it, placed
ones included. 4.x `fb.build()` without a list only rebuilds after the first build → 5.0 it is a full
build
Related: [Shared cache](shared-cache.md) (linked packages), [Shared mappings](shared-mappings.md)
