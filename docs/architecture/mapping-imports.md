# Mapping imports

[Docs](../README.md) › Architecture

## Rules

- Core decides whether a relative import that lands inside a mapping can be rewritten to the
  mapping's import name; the adapter only applies the answer in its bundler's resolve hook. Core
  passes the resolver to `setup` as `resolveMappingImport`, for mapping and exposed bundles and
  only when the config maps anything. It returns the import name, or declines.
- Core owns the resolver's lifetime: every bundle of a run shares one session, core's memory of what
  the libraries export, which starts anew
  with every run, rebuilds included, because a rebuild calls `build` without `setup`. Adapters never
  reset it.
- Each mapping and exposed bundle's `setup` gets a resolver of its own over that session. It records
  its answers to imports that cross into another mapping, so a rebuild can re-ask them and rebuild
  the bundles whose answer changed ([File watcher](file-watcher.md)).
- A mapping bundle of one package, with `chunks` on or one entry point, never gets its own names
  from its resolver: core declines an answer that is one of its specifiers, so the import stays
  relative and the bundler links to the file the bundle already has. The answer is still recorded,
  so a flip rebuilds the bundle. With `chunks: false` and several entry points the answer stands, as
  without code splitting an inlined file is copied into each entry.
- A bundle core does not build (an app build the adapter runs itself) takes a resolver from
  `fb.createMappingImportResolver()` at the start of each of its runs: a fresh one per call,
  `undefined` when nothing is mapped. One kept longer answers from stale barrels.
- It rewrites only when every runtime export of the imported file is exported by the mapping's
  entry point as the same binding. Same name is not enough.
- The analyzer lists what one file exports, or answers that it cannot tell. Core follows those names
  into other files (`src/lib/config/link-exports.ts`) by the rules of ES modules: a value a file
  exports itself hides what its stars carry, no star carries a `default`, and a name two stars
  carry with different bindings is not exported.
- An import that resolves to no file (a tsconfig path outside `sharedMappings`, or a missing file)
  counts as its own binding, so two files importing one name from one such path do not match.
- A name that is both a type and a value among the stars of a file is undecided, and a rewrite that needs
  it declines: compilers differ on whether the type hides the value.
- `export default x` counts as the binding of `x`, an imported one included. Only for a `let` or `var` of
  the file itself has it a binding of its own, since it keeps the value of that moment.
- A name a file takes from one that does not have it counts as a binding core cannot follow, as a
  bundler still exports it, as `undefined`: the rewrite declines unless the entry point has it too.
- A rewrite never skips code. An entry point can take all names of a file from the files behind it, so
  that the file itself does not run. The rewrite then needs an entry point that runs all the file leads
  to, packages and stylesheets included. Only files that hold nothing but imports, re-exports and types,
  as the analyzer's `onlyForwards` tells, may be left out: a folder's `index.ts` the entry point goes
  around is still shared. A name the file declares itself proves that it runs. For the rest, core walks
  the analyzer's value imports, reading each file once per run; a barrel's `export type … from './x'`
  does not reach `x`.
- Core reads the libraries at their real paths, the files exports and imports lead to included. A file
  reached both through a symlink and directly would otherwise count as two, and every rewrite that
  needs it would decline.
- Exports resolve only through core's resolve, which resolves no package: a file with
  `export * from '<package>'` cannot list its exports, so a rewrite that needs them declines.
  `export { X } from`, `export { default } from` and `export * as ns from` name what they export,
  so a file with those is rewritten when the entry point re-exports it. An entry point that takes
  the same name from the package itself does not match.
- A name an entry point only reaches through `export type * from` is not one of its exports: the
  compiled file has no such line.
- When it cannot prove that, it declines, and the file stays inlined: duplication, never
  breakage. A decline is not an error; the resolver reports when the entry point does not carry
  or run the file, so the library author can export it, and stays silent about a file or an entry
  point it cannot read.
- It rewrites onto the file the `sharedMappings` object maps a specifier to, which is the file the
  mapping bundle builds. No two published specifiers share a file
  ([Shared mappings](shared-mappings.md)), so there is never a choice.

## Why

- Mappings point at library source, so a compiler can emit a deep relative import into a mapping
  instead of its bare name. A relative import bypasses `bareImports`, so the bundler inlines that
  file while the import map also serves the mapping: it is evaluated twice, and anything that
  relies on one instance breaks.
- Every adapter needs the same answer, so core owns the rule. Every analyzer does too, so core follows
  the exports and the analyzer reads one file at a time.
- A file the library pulls in from outside an entry point's folder, its own or not, may import
  back into that folder. Rewritten to the library's own name, that import would make the bundle
  import itself and read the export before it is set. It is not an error: the source has no circle.
- A renamed or same-named export from another file would hand the app a different value, hence
  the binding check.

## Rejected

- Fixing it in the barrel: the compiler emits the same deep import either way.
- In a bundle of several packages, inlining a deep import when the library it belongs to loads the
  importing file: it removes the circle, but a walk over imports cannot tell one used at load from
  one used later. The second works, and would get a copy of its own when the page takes the library
  from another remote.
- Failing the build on deep imports: it breaks working builds and blames the app author.
- Widening the mapping bundle to cover the file: it widens the remote's public surface, and the
  mapping is bundled before the app build that finds the import.
- Pointing mappings at compiled library output, which removes the cause: it needs a
  workspace-wide change to how libraries are built and consumed.
- Publishing the deep file itself: ruled out by the barrel rule in
  [Published imports](published-imports.md).
- An analyzer that follows the exports itself (5.0 prereleases): each one had to repeat the rules of ES
  modules, and one mistake hands an app the wrong value.
- Adapters building the resolver themselves and resetting it where a build starts (4.x): every
  adapter carried the wiring, and a missed reset answered from stale barrels without a word.

## Limits

- An adapter that does not use the resolver keeps the duplication, and nothing checks for it.
- A relative `import()` reaches no resolve hook that asks, so it is always inlined, on a full
  build as on a rebuild.
- Some bundles can still read `undefined`, with a green build:
  - a bundle with `chunks: false` and several entry points, when one of them, or a file it pulls
    in, imports back into it;
  - a bundle of several packages, `build: 'all'` or a pool, and bundles that import each other: see
    [Mapping packages](mapping-packages.md#limits) for the errors and the way out;
  - a bundle of one package with several entry points, in nested folders too, when a file two of
    them use relies on something an entry point sets up at load: that file is a chunk, which runs
    before the entry point. The same goes for one entry point, when a file it loads with `import()`
    uses such a file. `chunks: false` on the package avoids it, unless a file imports back (above),
    and gives each entry point its own copy of the code they share.
- A bundle of one package can hold a second copy of a file, when a file it pulls in imports:
  - a file of a nested library that is a package of its own, which this one publishes more of than
    the nested one does: core warns there, and re-exporting the rest from the nested library avoids
    it;
  - its own file through a linked folder, with a bundler that keeps symlinks.
- An adapter that hands one bundle's resolver to another records the decision on the wrong
  bundle, which is then not rebuilt when it flips.
- Cost: per build run, core lists the exports of the files behind the deep imports and the entry points
  asked about, and walks the libraries' imports at most once.
- A file is read when a question first needs it, so a save during a run can mix two states of the disk
  until the next run.
- `export default x` of an imported variable that changes later counts as the variable itself: a rewrite
  can then swap the first value and the current one. No single file shows it.
- `import x; export default x` in files that import each other can be read before `x` has a value. It counts
  as `x` all the same, so one side of a rewrite can hold `undefined`.
- An unmarked import or re-export of a type counts as running the file it names, while a compiler may drop it: a
  rewrite can then still skip what that file runs. `import type` avoids it.
- So does an `import()` of the file, which may run it later or never. Declining those would give a feature
  that an entry point only loads lazily a second copy, and with it what it re-exports.
- An entry point that runs a file only through a tsconfig path outside `sharedMappings` seems not to run
  it: the rewrite declines, with a "does not re-export" warning. A relative import avoids it.
- An unmarked re-export of a type that its file has only through `export type *`, or that another file adds
  to it (`declare module`), looks like a name that is not there: a rewrite declines when the entry
  point leaves it out. `export type` avoids it.
- A file with code of its own that its entry point does not run is loaded a second time, with a
  "does not re-export" warning. Re-exporting from that file in the entry point avoids it.
- A "does not re-export" warning prints once per run, whichever bundle met the import first.
- Core cannot tell a package's type from a value: `export { SomeType } from '<package>'` in
  a file whose entry point leaves `SomeType` out declines, with a "does not re-export" warning.
  `export type` avoids both.
- An entry point with `export * from '<package>'` that also publishes a name the package exports: the
  rewrite does not see the clash. When that package is bundled in, the name is missing from the
  mapping and the import fails. TypeScript reports such a library (TS2308).
- A hand-written path that differs from the bundler's tsconfig target: a deep import into the
  tsconfig's file is declined and stays inlined.
- An unshared tsconfig alias to a mapping's file reaches it under another name, which can evaluate
  it twice.

Enforced by: `src/lib/config/link-exports.spec.ts`, `src/lib/config/link-exports-files.spec.ts`,
`src/lib/config/link-exports.real-bundler.spec.ts`, `src/lib/config/mapping-imports.spec.ts`,
`src/lib/config/mapping-imports.win32.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/bundle-selection.spec.ts`,
`src/lib/core/real-bundler.spec.ts`, `src/lib/core/linked-mappings.real-bundler.spec.ts`
Issues: core#122, core#133, core#134, core#227, core#299, core#334
History (4.x → 5.0): adapters built the resolver themselves → core passes it to `setup` and owns its
lifetime. The analysis read an installed package's declarations → it resolves no package, so an
`export *` from one declines. The analyzer followed exports across files → core does, and a rewrite no
longer skips code of a file its entry point goes around.
Related: [Shared mappings](shared-mappings.md), [Published imports](published-imports.md),
[Build adapter](build-adapter.md)
