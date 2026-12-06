# Externals

[Docs](../README.md) › Architecture

## Rules

- An external is a name core does not resolve: the host or another micro frontend provides it at
  runtime. The externals are the config's `externals` plus the adapter's. Shared packages and
  mappings are not externals but dependencies: core resolves, builds and publishes them. The
  bundler leaves both bare (see the [Glossary](../glossary.md)).
- Core defines how an import matches an external and exports the rule as `matchesExternal`
  (from `./internal`): a name also covers its subpaths, a single `*` is a wildcard, and the
  specifier is matched as written, never as a resolved path.
- Every bundle core plans and every check in core use this rule, and adapters apply it to every
  `external` they receive. An adapter for a bundler that matches externals exactly widens them,
  for example with a function that calls `matchesExternal`.
- `externals` in a federation config stay bare imports and are never published in
  `remoteEntry.json`, because the host or another loader provides them.
- The walk stops at an external: it never reads an external's package, nor its source when a
  tsconfig `paths` alias resolves it into the workspace, so a package or mapping that only an
  external imports is not shared. The external itself counts as reached and stays bare.
- Imports an adapter adds itself (a dev client, a polyfill) are declared on the adapter and merged
  into the same list, so users do not repeat them.
- Externals never cover a chunk import (one under the config's `chunkNames.importPrefix`): only
  the owner maps decide those, so a broad wildcard such as `@*` cannot hide an unlisted chunk (see
  [Chunks](chunks.md)).
- An adapter's own bundles follow the seed-or-check rule in [Build adapter](build-adapter.md).
- Keeping externals bare is the adapter's job: core sets the list and the rule and does not check
  the output.
- Externals apply to script imports only; a CSS `@import` or `url()` is the adapter's to handle.

## Why

- Core and the bundler both decide what is external: the bundler to leave an import bare, core to
  check that the import map will resolve it and to tell user externals from shared packages.
  Bundlers match externals differently, and when the two disagree, an import is left bare that
  nothing resolves at runtime, or inlined where it should have been shared.
- What an external imports is resolved by whoever provides it. Walking into it would resolve it
  anyway and share packages for code this build never bundles.

## Rejected

- A separate list for adapter-added imports: such an import has to be external anyway, and one
  list with one rule cannot drift.
- Walking into externals like any other reached package (4.x): it shared what only an external
  imports, for code the host provides.
- A check that externals stayed bare in the output: it re-checks adapter behaviour the contract
  already specifies.

## Limits

- A broad external hides everything under it, including a shared package's entry points, so
  adapter externals should be exact or scoped.
- A name that is both shared or mapped and external is unsupported. Today it is still published,
  since the walk reaches it. Past a shared package the walk does not go, so what only it imports is
  pruned; into a selected mapping it does, as core bundles the mapping, so what only the mapping
  imports stays shared.

Enforced by: `src/lib/utils/path-patterns.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/config/get-used-dependencies.spec.ts`, `src/lib/core/characterisation.spec.ts`
Issues: core#183, core#185, core#186
History: the walk descends into externals → 5.0 the walk stops at externals (D41)
Related: [Build adapter](build-adapter.md), [Published imports](published-imports.md)
