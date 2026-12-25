# Externals

[Docs](../README.md) › Architecture

## Rules

- An external is a name core does not resolve: the host or another micro frontend provides it at
  runtime. The externals are the config's `externals` plus the adapter's. Shared packages and
  mappings are not externals but dependencies: core resolves, builds and publishes them. The
  bundler leaves both bare (see the [Glossary](../glossary.md)).
- Core defines how an import matches a name in `bareImports` (an external or a dependency) and
  exports the rule as `matchesName` (from `./internal`): a name also covers its subpaths, a single
  `*` is a wildcard, and the specifier is matched as written, never as a resolved path.
- A slash at the end of a bare name is dropped, by core in the walk and by the adapter in what it
  leaves bare: `require('buffer/')` asks for the shared `buffer`.
- Every bundle core plans and every check in core use this rule, and adapters apply it to every
  `bareImports` they receive. An adapter for a bundler that matches exactly widens them, for
  example with a function that calls `matchesName`.
- `externals` in a federation config stay bare imports and are never published in
  `remoteEntry.json`, because the host or another loader provides them.
- The walk stops at an external: it never reads an external's package, nor its source when a
  tsconfig `paths` alias resolves it into the workspace, so a package or mapping that only an
  external imports is not shared. The external itself counts as reached and stays bare.
- Externals win: a name both declared in `shared` or `sharedMappings` and matched by an external
  is not walked, built or published. Normalize drops a `shared.packages` key an external covers
  before it looks any package up, so a package the host provides need not be installed; it drops
  the rest of the declarations before the walk, and again after wildcard mappings expand, and
  warns once per declaration (a package key and a custom key of one name warn apart, since each is
  left out on its own). The warning names what silences it:
  the builder's `.skip()` for a package or mapping, removing a `custom` key, and
  `secondaries.exclude` for an entry point of a package the externals only partly cover.
- Imports an adapter adds itself (a dev client, a polyfill) are declared on the adapter and merged
  into the same list, so users do not repeat them.
- A `custom` key in `shared` is a dependency like any shared package: it joins `bareImports`, and
  the walk opens its `entryPoint` when something reaches it.
- The runtime packages (`es-module-shims`, `@softarc/native-federation-orchestrator`,
  `@softarc/native-federation-runtime`, `vanilla-native-federation`) are neither: `fromPackageJson()`
  leaves them out, so the bundler inlines them unless the config shares one deliberately or lists
  it in `externals`.
- A chunk import is relative by default, so no external meets it. Under
  `chunkFiles.relative: false` `chunkImports` declares the bare chunk names before
  externals are read, and a chunk stem equal to an external fails the build; a wildcard never
  makes that collision (see [Chunks](chunks.md)).
- An adapter's own bundles follow the seed-or-check rule in [Build adapter](build-adapter.md).
- Keeping externals bare is the adapter's job: core sets the list and the rule and does not check
  the output.
- Externals apply to script imports only; a CSS `@import` or `url()` is the adapter's to handle.

## Why

- Core and the bundler both decide what stays bare: the bundler to leave an import bare, core to
  check that the import map will resolve it and to tell user externals from shared packages.
  Bundlers match these names differently, and when the two disagree, an import is left bare that
  nothing resolves at runtime, or inlined where it should have been shared.
- `buffer/` is how npm code asks for the package instead of Node's own `buffer`. An import map
  refuses a key that ends in `/` unless its address does too, so it cannot be published as written.
- What an external imports is resolved by whoever provides it. Walking into it would resolve it
  anyway and share packages for code this build never bundles.

## Rejected

- Not sharing a name with a slash at its end: a second copy is bundled, and bundlers whose own
  matching covers subpaths still leave it bare.
- Only not publishing such a name: the import stays broken until the user skips the package.
- A separate list for adapter-added imports: such an import has to be external anyway, and one
  list with one rule cannot drift.
- Walking into externals like any other reached package (4.x): it shared what only an external
  imports, for code the host provides.
- A check that externals stayed bare in the output: it re-checks adapter behaviour the contract
  already specifies.
- Publishing a name that is both declared and external: core would build and publish what the
  config says something else provides, and a wildcard external would hide some of a declaration's
  entry points but not others.

## Limits

- A broad external hides everything under it, including a shared package's entry points, so
  adapter externals should be exact or scoped.
- A reached external subpath still counts as reaching its package. With
  `secondaries: { prune: false }` on `@org/ds`, an import of only the external `@org/ds/runtime`
  keeps every entry point of `@org/ds` published, although nothing imports them.

Enforced by: `src/lib/utils/path-patterns.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/config/drop-external-declarations.spec.ts`, `src/lib/config/discovery/walk.spec.ts`, `src/lib/core/characterisation.spec.ts`
Issues: core#183, core#185, core#186
History: the walk descends into externals → 5.0 the walk stops at externals (D41). A name both
declared and external is published → 5.0 externals win, the declaration is dropped with a warning
→ 5.0 a covered `shared.packages` key is dropped before the lookup, so an uninstalled one builds
Related: [Build adapter](build-adapter.md), [Published imports](published-imports.md)
