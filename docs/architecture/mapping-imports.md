# Mapping imports

[Docs](../README.md) › Architecture

## Rules

- Core decides whether a relative import that lands inside a mapping can be rewritten to the
  mapping's import name; the adapter only applies the answer in its bundler's resolve hook. Core
  passes the resolver to `setup` as `resolveMappingImport`, for mapping and exposed bundles and
  only when the config maps anything. It returns the import name, or declines.
- Core owns the resolver's lifetime. It holds one on the build's cache, which every `init`
  creates anew, and starts its session anew at the start of every run, rebuilds included, because
  a rebuild calls `build` without `setup`. Every bundle of a run shares that session. Adapters
  never reset it.
- Each mapping and exposed bundle's `setup` gets a resolver of its own over that one. It records
  every answer to an import that crosses into another mapping in the bundle's record, so a
  rebuild re-asks them at the start of the run and rebuilds the bundles whose answer changed
  ([File watcher](file-watcher.md)). An import outside every mapping, or within the importer's own,
  is not recorded.
- A mapping bundle of one package, with `chunks` on or one entry point, never gets its own names
  from its resolver: core declines an answer that is one of its specifiers, so the import stays
  relative and the bundler links to the file the bundle already has. The answer is still recorded,
  so a flip rebuilds the bundle. With `chunks: false` and several entry points the answer stands, as
  without code splitting an inlined file is copied into each entry.
- A bundle core does not build (an app build the adapter runs itself) takes a resolver from
  `fb.createMappingImportResolver()` at the start of each of its runs: a fresh one per call,
  `undefined` when nothing is mapped.
- It rewrites only when every runtime export of the imported file is exported by the mapping's
  entry point as the same binding, as the analysis provider resolves it. Same name is not enough. An import
  the analysis cannot resolve (a tsconfig path outside `sharedMappings`, or a missing file) counts
  as its own binding, so two files importing one name from one such path do not match.
- The analysis resolves only through core's resolve, which resolves no package: a file with
  `export * from '<package>'` cannot list its exports, so a rewrite that needs them declines.
  `export { X } from`, `export { default } from` and `export * as ns from` name what they export,
  so a file with those is rewritten when the entry point re-exports it. An entry point that takes
  the same name from the package itself does not match.
- Whether the barrels reach a file, which tells an unpublished file from an unreadable one, is
  core's own walk over the navigator's value imports, not the analysis's: a barrel's
  `export type … from './x'` does not reach `x`.
- When it cannot prove that, it declines, and the file stays inlined: duplication, never
  breakage. A decline is not an error; the resolver reports when the entry point does not carry
  the file, so the library author can export it.
- One file has one specifier: normalize lets no two published specifiers share a file
  ([Shared mappings](shared-mappings.md)), so the rewrite needs no tie-break.
- It rewrites onto the file the `sharedMappings` object maps a specifier to, which is the file the
  mapping bundle builds.

## Why

- Mappings point at library source, so a compiler can emit a deep relative import into a mapping
  instead of its bare name. A relative import bypasses `bareImports`, so the bundler inlines that
  file while the import map also serves the mapping: it is evaluated twice, and anything that
  relies on one instance breaks.
- Every adapter needs the same answer, so core owns the rule.
- A file the library pulls in from outside an entry point's folder, its own or not, may import
  back into that folder. Rewritten to the library's own name, that import made the bundle import
  itself and read the export before it was set. It is not an error: the source has no circle.
- The policy reads only the navigator and an analysis session, so what the answer is computed
  from (the provider the adapter passes) can change without touching the policy.
- A resolver answers from the files as its session first read them, so a session kept across
  runs answers from stale barrels.
- A renamed or same-named export from another file would hand the app a different value, hence
  the binding check.

## Rejected

Recorded so they are not proposed again:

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
- A tie-break between two specifiers on one file (the one in a declared `.package()`, else the
  first in code-unit order): normalize throws for two specifiers on one file instead.
- Adapters building the resolver themselves (`createMappingImportResolver` in `./internal`, from
  the `mappedPaths` setup received) and calling its `reset()` where a build starts: every adapter
  carried the wiring, and a missed reset answered from stale barrels without a word.
- Passing the last program as `oldProgram`: with every file unchanged, TypeScript keeps the old
  module resolutions unless the host reports them invalid, which needs a file watcher, and core
  reads through an `IoPort` with none. A file added beside a directory index would go unseen.

## Limits

- An adapter that does not use the resolver keeps the duplication, and nothing checks for it.
- A relative `import()` reaches no resolve hook that asks, so it is always inlined, on a full
  build as on a rebuild.
- Some bundles can still read `undefined`, with a green build:
  - a bundle with `chunks: false` and several entry points, when one of them, or a file it pulls
    in, imports back into it;
  - a bundle of several packages, `build: 'all'` or a pool, when a file they pull in imports one of
    them by a relative path: it still gets the name (see
    [Mapping packages](mapping-packages.md#limits) for the errors and the way out);
  - bundles that import each other, directly, in a ring, or through a file of no library that both
    pull in and that imports from both (same place);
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
- Cost: one analysis session over the mappings per build run (with `./typescript`, a TypeScript
  program), and a walk over the navigator's imports from the entry points when a decline asks.
  `./typescript` keeps the files of its last program, for every session it opens: a file whose
  text is unchanged is not parsed or bound again, except one declaring an ambient module.
- That reuse assumes every session of one provider resolves through core's `resolve` over the same
  mappings. A session alive across an edit answers from its own program until the next `reset()`.
  On TypeScript 5.0-5.2 a file shared with a later program carries that program's resolutions, so
  the earlier session may instead answer with fewer names, decline, or follow an import as the disk
  now resolves it to a file it holds; never with a binding its program lacks.
- A "does not re-export" warning prints once per run, whichever bundle met the import first.
- The analysis cannot tell a package's type from a value: `export { SomeType } from '<package>'` in
  a file whose entry point leaves `SomeType` out declines, with a "does not re-export" warning.
  `export type` avoids both.
- An entry point with `export * from '<package>'` that also publishes a name the package exports: the
  rewrite does not see the clash. When that package is bundled in, the name is missing from the
  mapping and the import fails. TypeScript reports such a library (TS2308).
- A resolver taken once from `fb.createMappingImportResolver()` and kept answers from stale
  barrels.
- A hand-written path that differs from the bundler's tsconfig target: a deep import into the
  tsconfig's file is declined and stays inlined.
- An unshared tsconfig alias to a mapping's file reaches it under another name, which can evaluate
  it twice.

Enforced by: `src/lib/config/mapping-imports.spec.ts`, `src/lib/typescript/analysis.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/bundle-selection.spec.ts`,
`src/lib/core/real-bundler.spec.ts`
Issues: core#122, core#133, core#134, core#227, core#299, core#334
History: core#124 resolver plus pre-compiled mappings (closed, split) → core#133 resolver that
checks each binding → core#227 resolves symlinked directories → 5.0 core passes the resolver and
owns its lifetime → 5.0 one specifier per file, no tie-break → 5.0 a resolver per bundle,
its decisions re-asked at the start of every rebuild → 5.0 a bundle of one package is never given
its own names
Related: [Shared mappings](shared-mappings.md), [Published imports](published-imports.md),
[Build adapter](build-adapter.md)
