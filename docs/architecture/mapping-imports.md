# Mapping imports

[Docs](../README.md) › Architecture

## Rules

- Core decides whether a relative import that lands inside a mapping can be rewritten to the
  mapping's import name; the adapter only applies the answer in its bundler's resolve hook.
  `createMappingImportResolver` (from `./internal`) returns the import name, or declines.
- It rewrites only when every runtime export of the imported file is exported by the mapping's
  entry point as the same binding, as TypeScript resolves it. Same name is not enough. An import
  the analysis cannot resolve (a tsconfig path outside `sharedMappings`, or a missing file) counts
  as its own binding, so two files importing one name from one such path do not match.
- The analysis loads an installed package's declarations only for a file that publishes names from
  it: by `export … from`, or by exporting what it imports. Any other import of a package stays
  unresolved. Inside a loaded package, files imported by relative path are all followed: typings may
  declare the package's API in a file they only import.
- When it cannot prove that, it declines, and the file stays inlined: duplication, never
  breakage. A decline is not an error; the resolver reports when the entry point does not carry
  the file, so the library author can export it.

## Why

- Mappings point at library source, so a compiler can emit a deep relative import into a mapping
  instead of its bare name. A relative import bypasses `external`, so the bundler inlines that
  file while the import map also serves the mapping: it is evaluated twice, and anything that
  relies on one instance breaks.
- Every adapter needs the same answer, so core owns the rule.
- A renamed or same-named export from another file would hand the app a different value, hence
  the binding check.

## Rejected

Recorded so they are not proposed again:

- Fixing it in the barrel: the compiler emits the same deep import either way.
- Failing the build on deep imports: it breaks working builds and blames the app author.
- Widening the mapping bundle to cover the file: it widens the remote's public surface, and the
  mapping is bundled before the app build that finds the import.
- Pointing mappings at compiled library output, which removes the cause: it needs a
  workspace-wide change to how libraries are built and consumed.
- Publishing the deep file itself: ruled out by the barrel rule in
  [Published imports](published-imports.md).
- Passing the last program as `oldProgram`: with every file unchanged, TypeScript keeps the old
  module resolutions unless the host reports them invalid, which needs a file watcher, and core
  reads through an `IoPort` with none. A file added beside a directory index would go unseen.

- Loading no installed package at all: a file that publishes a package's names could not be compared
  with the entry point, so it would stay inlined.

## Limits

- An adapter that does not use the resolver keeps the duplication.
- Cost: a TypeScript program over the mappings, built once per build. Files unchanged since the
  last program are not parsed or bound again, except those declaring an ambient module.
- A re-export that only an ambient `declare module` answers (`events` through `@types/node`, a
  `*.svg` declaration) declines, unless something else loads the file that declares it.
- Exports that typings add to their own package through a bare import (`import 'pkg/extra'`) are not
  seen. A file with `export * from 'pkg'` can then be rewritten to an entry point that lists the
  package's names by hand and misses those.

Enforced by: `src/lib/config/mapping-imports.spec.ts`
Issues: core#122, core#133, core#134, core#227, core#299, core#334
History: core#124 resolver plus pre-compiled mappings (closed, split) → core#133 resolver that
checks each binding → core#227 resolves symlinked directories
Related: [Shared mappings](shared-mappings.md), [Published imports](published-imports.md)
