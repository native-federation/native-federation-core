# Mapping imports

[Docs](../README.md) › Architecture

## Rules

- Core decides whether a relative import that lands inside a mapping can be rewritten to the
  mapping's import name; the adapter only applies the answer in its bundler's resolve hook. Core
  passes the resolver to `setup` as `resolveMappingImport`, for mapping and exposed bundles and
  only when the config maps anything.
- It rewrites only when the entry point exports every value of the imported file as the same binding
  (the same name is not enough), and no code is skipped.
- Same binding: the analyzer lists what one file exports, and core follows the names into other files
  by the rules of ES modules (`src/lib/config/link-exports.ts`). It resolves no package, so a file with
  `export * from '<package>'` cannot be listed.
- No code skipped: the entry point runs the file and all it leads to when it loads, packages and
  stylesheets included. Only files with nothing but imports, re-exports and types may be left out, such
  as a folder's `index.ts` (the analyzer's `onlyForwards`).
- When it cannot prove both, it declines and the file is bundled into the importer: duplication, never
  breakage. A "does not re-export" warning tells the library author what to export.
- Core owns the resolver's lifetime. The bundles of a run share what core read of the libraries, and
  every run, rebuilds included, starts anew. Adapters never reset it.
- Each mapping and exposed bundle's `setup` gets a resolver of its own. It records its answers, so a
  rebuild can ask again and rebuild the bundles whose answer changed ([File watcher](file-watcher.md)).
- A mapping bundle of one package, with `chunks` on or one entry point, never gets its own names
  from its resolver: the import stays relative, and the bundler links to the file it already has.
- A bundle core does not build (an app build the adapter runs itself) takes a resolver from
  `fb.createMappingImportResolver()` at the start of each of its runs. One kept longer answers from
  stale barrels.

## Why

- Mappings point at library source, so a compiler can emit a deep relative import into a mapping
  instead of its bare name. A relative import bypasses `bareImports`, so the bundler inlines that
  file while the import map also serves the mapping: it is evaluated twice, and anything that
  relies on one instance breaks.
- Every adapter needs the same answer, so core owns the rule. Every analyzer does too, so core follows
  the exports and the analyzer reads one file at a time.
- A bundle that imports its own name would import itself, and read an export before it is set.

## Rejected

- Fixing it in the barrel: the compiler emits the same deep import either way.
- In a bundle of several packages, inlining a deep import when the library it belongs to loads the
  importing file: it removes the circle, but a walk over imports cannot tell one used at load from
  one used later. The second works, and would get a copy of its own when the page takes the library
  from another remote.
- Rewriting to an entry point's name within one folder too: between folders it corrects what a compiler
  emits, within one it overrules the config, which made them two libraries. It also broke working builds:
  a bundler may not know the names of an external `export *` behind a second one, and two bundles could
  wait for each other, so that one read `undefined`.
- Failing the build on deep imports: it breaks working builds and blames the app author.
- Widening the mapping bundle to cover the file: it widens the remote's public surface, and the
  mapping is bundled before the app build that finds the import.
- Pointing mappings at compiled library output, which removes the cause: it needs a
  workspace-wide change to how libraries are built and consumed.
- Publishing the deep file itself: ruled out by the barrel rule in
  [Published imports](published-imports.md).
- An analyzer that follows the exports itself: each one had to repeat the rules of ES modules, and one
  mistake hands an app the wrong value.
- Adapters building the resolver themselves and resetting it where a build starts (4.x): every
  adapter carried the wiring, and a missed reset answered from stale barrels without a word.

## Limits

- An adapter that does not use the resolver keeps the duplication, and nothing checks for it.
- Two mapping packages in one folder are two libraries, and a file one of them imports by path is bundled
  into it, also when it is the other's entry point. Make them one package with `.package()`, or import by
  name.
- A library that is only imported by path is not published, so each importer bundles a copy, without a
  message. From another folder, `secondaries.include` on that library is enough: it is then published, and
  those imports become its name.
- A file with code of its own that its entry point goes around is loaded a second time, with a copy of
  its own of what it imports from the library, services included. Re-export from that file in the entry
  point.
- An import of a type without `type` counts as running its file, so code can still be skipped. Write
  `import type`.
- A bundle can read `undefined`, with a green build, when a file relies on what an entry point sets up at
  load, or imports back into a bundle with `chunks: false`. For several packages in one bundle, see
  [Mapping packages](mapping-packages.md#limits).
- A file of a nested library that is a package of its own is copied when that package does not export all
  this one does. Core warns; re-export the rest from the nested library.
- A library can be evaluated twice when a path in `sharedMappings` differs from the tsconfig's target, or
  when an unshared alias names a mapping's file.

Enforced by: `src/lib/config/link-exports.spec.ts`, `src/lib/config/link-exports-files.spec.ts`,
`src/lib/config/link-exports.real-bundler.spec.ts`, `src/lib/config/mapping-imports.spec.ts`,
`src/lib/config/mapping-imports.win32.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/bundle-selection.spec.ts`,
`src/lib/core/real-bundler.spec.ts`, `src/lib/core/linked-mappings.real-bundler.spec.ts`
Issues: core#122, core#133, core#134, core#227, core#299, core#334
History (4.x → 5.0): adapters built the resolver themselves → core passes it to `setup` and owns its
lifetime. The analysis read an installed package's declarations → it resolves no package. A rewrite
could skip code of a file its entry point goes around → it declines.
Related: [Shared mappings](shared-mappings.md), [Published imports](published-imports.md),
[Build adapter](build-adapter.md)
