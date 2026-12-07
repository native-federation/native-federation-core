# Shared packages

[Docs](../README.md) › Architecture

## Rules

- `shared` is plain data: `{ packages, custom }`, both optional, no other key. `packages` is the
  chain `fromPackageJson()` records (`{ base, ops, projectPaths }`, told apart by `ops` being an
  array) or a hand-written map of package name to config. `withNativeFederation` calls `.get()` on
  a builder and reads nothing; normalize reads the `package.json` files when the build starts. A
  package map directly in `shared`, a `fromPackageJson()` result nested in `packages` and a
  recorded call core does not know throw. `shareAll()`, `share()`, `.filter()` and a `packageInfo`
  field throw, naming their v5 form and the migration guide.
- `custom` maps a key to one file with no package around it: `entryPoint` (resolved from the
  workspace root) and `version` (an exact semver version, not `'auto'`) are required, `esm` and
  `prune` optional, plus the package config fields. It is never looked up in `node_modules`, starts from the defaults table and publishes `~`
  on its `version`, floored. Any other field, `secondaries` and `packageJson` included, throws.
  `.custom(map)` adds entries; a later call wins per name. A key equal to or under a package the
  calls and the top-level `skip` left throws, since one specifier would be published twice; a name
  they removed, a runtime package included, is fine.
- `packageJson` on an `.override` or a hand-written key places that package outside
  `node_modules` (vendored, a prebuilt checkout): it is resolved from the workspace root, must
  exist, and becomes the package's recorded `package.json`, so the package keeps its `exports`, its
  secondaries and its own version; a declared protocol value (`workspace:*`, `catalog:`) reads that
  version too. Such a key needs no declaration, and any call may name it while the result still
  places it: a later `.override` without `packageJson` unplaces it. Two keys of one package placed
  at different files throw. With no declared
  range and none set, `'auto'` takes `~` on its own version, floored, with one warning per package
  naming `requiredVersion`; `{ range }` applies to the version itself, without a warning; a
  version-less `package.json` throws unless `version` is set. A hand-written key is shared as
  written (D26, D24) until sharing/05 and (b): `'auto'` is published as is, with no warning and no
  secondaries. In `.patch()` or the base cfg it throws: it would point every package the call names
  at one file. A package outside every `node_modules`, placed or linked, is watched and keyed on its
  content.
- A reached `custom` entry is walked from its `entryPoint`. One nothing reaches is pruned, unless it
  sets `prune: false`: then it is published, and what it imports is reached.
- The recorded calls apply in the order written, each to what the calls before it left: `.only`
  keeps the matching packages, `.skip` removes them, `.patch` merges into their config, and
  `.override` replaces a package's config and adds it if it is missing. `.only` and `.patch` never
  add; a name an earlier call removed is a silent no-op for them. `.only`, `.skip` and `.patch`
  match a name as `matchesName` does: the name, what sits under it at `/`, and one `*`.
- The chain starts from every dependency but the runtime packages (`es-module-shims`,
  `@softarc/native-federation-orchestrator`, `@softarc/native-federation-runtime`,
  `vanilla-native-federation`): they load before the import map. An `.override` adds one back
  without a word. Core has no other skip list; the walk leaves out what nothing imports.
- `.skip()` and the top-level `skip` take package names; a RegExp or a function throws, naming the
  migration guide.
- A name in `.only`, `.patch` or `.override`, and a hand-written key, must match a dependency of a
  source `package.json` (the `projectPath` folders; the workspace root for a hand-written map), or
  normalize throws. A subpath name matches through its package. `.skip` is never checked:
  removing what is absent is what it asks for. Nothing is checked against what earlier calls left.
- Without `shared` nothing is shared, with an info line. A `shared` that selects nothing, `{}`
  included, warns once.
- `fromPackageJson(cfg, projectPath)` takes one folder or several; a dependency takes its range
  from the first folder whose `package.json` declares it, with a warning when a later one declares
  another. A listed folder without a `package.json` throws, naming the `projectPath` and the file.
  A hand-written map reads the `package.json` at the workspace root.
- Normalize records each shared package's own `package.json` once, as `packageJson` on the
  normalized package, looked up from the folder that declares it; its entry points share it. Every
  later reader (versions, the entry file, the import scan, the linked-dep watch set and the cache
  key) reads that file. A declared package that is not installed records none.
- A shared package is published as one unit, not entry point by entry point: one `shared` record
  in `remoteEntry.json` (`$version: 'v5'`), with each entry point's file under `entries`. Shared
  mappings are published the same way. The record lists in `chunks` every chunk its entry points
  reach (see [Chunks](chunks.md)), whichever shared bundles they are built in.
- Config is per package, like an npm package, not per entry point. `requiredVersion`,
  `singleton`, `strictVersion`, `version`, `build`, `pool`, `chunks`, `shareScope` and `preload`
  come from the package's main entry, else from its first listed entry point. They are aligned
  once, when the config is normalized, before anything picks a bundle. An entry point that leaves a
  field unset inherits it; one that sets it differently builds, with one warning per package naming
  the ignored fields. When the main entry sets no `version`, a `version` on another entry point is
  dropped without being named: one that `.override()` stamps on an `'auto'` entry cannot be told from
  one written by hand. Pin a version on the main entry. `platform` is not package config: an entry
  point keeps its own.
- Only a `.package()` declaration groups mappings into one package; every other mapping is a
  package of its own (see [Mapping packages](mapping-packages.md)).
- The version each entry point reads from its own `package.json` is a fact about the record, not
  config, so `remoteEntry.json` assembly aligns it the same way, silently: the record publishes
  the main entry's `version` and `requiredVersion`, else the first published entry point's, in
  build order.
- Only packages of one pool can disagree on `chunks`; the first one listed wins, with a warning.
- It has one version for all its entry points: the installed one, unless the config pins a
  version. The declared range is a last resort, with a warning. A vendored copy of an installed
  package pins its version, or it is published as the installed one.
- Every input form starts from one defaults table: `singleton: true`, `strictVersion: true`,
  `requiredVersion: 'auto'`. The base cfg of `fromPackageJson()` fills on top of it for every
  dependency; an `.override` and a hand-written key each start from the table alone. A field set
  to `undefined` is unset: it keeps the default, or what an earlier call set. Every selected
  package resolves its `requiredVersion` and `version` one way, whichever call put it there.
  `fromPackageJson()` without a base also sets `build: 'package'`; a passed base has no `build`.
- An inferred `requiredVersion` keeps a declared semver range (`{ range }` still applies to it). A
  declared value that is not (`catalog:`, `workspace:`, `npm:`, `file:`, a dist-tag) publishes `~`
  on the installed version, floored (`17.3.5` → `~17.3.0`; a prerelease keeps its tag,
  `~18.0.0-rc.1`), or `{ range }` applied to it. With nothing installed, or no valid `version` in
  its `package.json`, the declared value is kept.
- An `.override` starts the package it names over from the defaults and adds it if absent; it never
  touches another package whose name starts with it.
- Which file an entry point bundles follows the package's `exports` and its `platform`: see
  [Package resolution](package-resolution.md).
- Secondary entry points core expands from a shared package inherit its settings.
- With `ignoreUnusedDeps` (the default), only the entry points the build reaches are published.
  A shared package nothing reaches is dropped; `keepAll` keeps every entry point of one that is
  still reached.
- The import scan starts from the exposed modules and every file in the adapter's `entryPoints`,
  together; a starting file that does not exist throws, naming `entryPoints` when it comes from
  there. With neither, the scan throws.
- The import scan walks the navigator's value imports from those files, and from each package it
  reaches. A bare import resolves as the build's tsconfig resolves it (`baseUrl`, package.json
  `imports`), with the alias file's `paths`. One that resolves into an installed package, or not
  at all, marks its package used: a value import, `require()` or one the compiler injects (`tslib`,
  `<jsxImportSource>/jsx-runtime`). A type import, a `/// <reference>` directive and every import
  of a `.d.ts` mark nothing and are not followed, nor is an asset import (`'pkg/theme.css'`).
  Which import is a type import is syntax only: `import { type C, D }` is a value import, and so
  is `import { type B }` under `verbatimModuleSyntax`, or under `importsNotUsedAsValues`
  `preserve` or `error` on TypeScript 5.0–5.4.
- The walk stops at an external (the config's `externals` and the adapter's, matched as
  `matchesName` does): it does not read the external's package, so a package only an external
  imports is not marked used. A shared key an external matches is dropped before the walk, with a
  warning: externals win (see [Externals](externals.md)).
- An import that resolves to a `.d.ts` is followed into the script it describes: the one beside
  it, else the one its nearest package.json resolves for the entry point whose types name it
  (`exports` with the config's `platform`, else `module`, else `main`). So a tsconfig `paths`
  alias into a built library (`dist/lib` with `index.d.ts` and `fesm2022/*.mjs`) marks what the
  library's script imports.
- Which install of a package the import scan reads: see
  [Package resolution](package-resolution.md#which-install-the-unused-dependency-scan-reads).
- `preload: true` on a shared package is published on its record as `preload`. Like any config
  field, it is part of the shared bundle's config state, so toggling it renames the bundle's entry
  files on a rebuild; it changes nothing else in the build. It asks the runtime to fetch the
  package, with the `initial` chunks of its record, once the import map is in place, before
  anything imports it. Other packages built in the same bundle are not fetched with it. Like the
  rest of the package config, it comes from the package's main entry.

## Why

- The runtime serves a shared singleton package as a whole, at one version. A remote that
  publishes the entry points of one package at different versions, or with different settings,
  runs its own copy of the whole package next to the shared one, with no error.
- A shared package's version names the bytes in its file. A declared mapping package publishes
  one version for all its libraries instead (see [Mapping packages](mapping-packages.md)).
- Publishing every entry point of every dependency makes `remoteEntry.json` and the shared
  bundles far larger than what the app uses.
- Fetching a package before it is used is speculative, so it is opt-in per package: the remote
  knows a package is heavy and always needed by what it exposes.
- The compile drops a type import, so nothing reached only through one runs in the browser.
- A declaration file only describes; the bundler resolves the same import to the script, so that
  is what runs.
- An adapter's `entryPoints` are the files it builds with core's `bareImports` besides the exposed
  modules (see [Build adapter](build-adapter.md), seed or check); a package only they import must
  be published too.

## Rejected

- Adding `build: 'package'` to a passed base: every existing config that leaves out `build` would
  silently switch to per-package bundles, and `build` has no value that turns it back off. sharing/07
  makes it the default for every form at once.
- Selection independent of call order (4.x): `.only` calls unioned and an override bypassed every
  filter and skip, so no later call could take back an earlier one, and a patch on an overridden
  package was dropped with a warning.
- A default skip list in core (`DEFAULT_SKIP_LIST`, with RegExp and function entries): it had to
  guess which packages an app never loads, one entry (`'tslib/'`) never matched, and a user could
  not undo it. The walk leaves out what nothing imports; only the runtime packages, which must load
  before the import map, stay out by default.
- `packageInfo` on a shared key (4.x): it pointed a dependency at a file but kept its package's
  name, version lookup and secondaries, so a reached one was never walked and a vendored package
  lost its `exports`. A bare file is a `custom` entry; a package outside `node_modules` keeps its
  package.json through `packageJson`.
- Taking the version from the declared range in `package.json`: a range does not name the bytes,
  so an upgrade would keep serving old files under the old version.
- One record per entry point (`features.denseExternals: false`, the 4.x default): a host could
  take one package's entry points from different remotes, at different versions.
- Splitting entry points with different config into records that share a `packageName` (4.x dense
  records): the runtime serves the package as one unit, so the split records only looked
  independent.
- Preloading a package once any of its entry points sets `preload` (4.x): a second rule for one
  field, where the package config already says which entry point decides.
- Counting type imports (4.x) and `/// <reference>` directives: a package or mapping reached only
  through them is published and never loaded.
- Scanning the adapter's `entryPoints` only when nothing is exposed (4.x): in a remote that also
  exposes modules, a package only the app's own entry imports was pruned and bundled into it
  instead of shared.
- Walking into externals (4.x): what only an external imports was shared, for code the host
  provides.

## Limits

- Pruning depends on the import scan. An entry point it misses but the output still imports is
  caught by the bare-import check, not served silently (see
  [Published imports](published-imports.md)). So is a runtime import a navigator labels a type.
- An import that resolves to a `.d.ts` with no script beside it, and none its package.json names
  for it, is not followed: a package only that script imports is not marked used and is bundled
  into the importer, without a message. Set `features.ignoreUnusedDeps: false` to publish it
  anyway.
- A tsconfig `paths` alias that points a package name into `node_modules` reads as a workspace
  file when the install is hoisted, so the package is not marked used; with a linked install
  (pnpm) the resolved file lies outside the alias target and the package is marked used, as on
  4.x.
- A `custom` entry is keyed on its `version` and where its `entryPoint` lies, not on the file's
  content, and no watch set covers it, as with 4.x `packageInfo`: after an edit to the file, the
  shared cache keeps serving the old bundle until `version` changes or the cache folder is deleted.

Enforced by: `src/lib/config/with-native-federation.spec.ts`,
`src/lib/config/from-package-json.spec.ts`, `src/lib/config/resolve-shared.spec.ts`,
`src/lib/config/package-config.spec.ts`, `src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/output/densify-externals.spec.ts`, `src/lib/core/build/assemble-federation-info.spec.ts`,
`src/lib/config/remove-unused-deps.spec.ts`, `src/lib/config/select-packages.spec.ts`,
`src/lib/config/custom-dependencies.spec.ts`, `src/lib/config/placed-packages.spec.ts`,
`src/lib/config/get-used-dependencies.spec.ts`, `src/lib/config/discovery/walk-imports.spec.ts`,
`src/lib/typescript/navigator.spec.ts`,
`src/lib/core/characterisation.spec.ts` (D1, D2, D3, D4, D5, D6, D12, D13, D18, D27, D39, D41,
D42, D43, D44, D45)
Issues: core#104, core#120, core#169, core#233, core#234
History: one record per entry point, dense records opt-in with `features.denseExternals` → 5.0
dense records only, the flag removed → 5.0 one config per package, taken from its main entry;
an entry point set apart warns instead of splitting the record. Import scan: adapter `entryPoints`
only without exposes, type imports counted → 5.0 exposes and `entryPoints` together, value imports
only → 5.0 the walk stops at externals; a shared key an external matches is dropped with a
warning. Declaration: `shareAll()`/`share()`/`fromPackageJson().get()` read package.json files while
the config evaluated, through a process-global config context, several spreads unioning (D27); the
scan opened a shared package from the workspace root while its version and entry came from the
adapter's `packageJson` folder (D43) → 5.0 `shared` is plain data read at build start, one
`package.json` per package recorded in normalize, several folders in one `fromPackageJson()` call. Selection: `.only` calls unioned,
an override bypassed every filter and skip, a patch on an overridden package was ignored, and a
default skip list with RegExp and function entries dropped build and type packages (D5, D6, D13,
D44) → 5.0 the calls apply in the order written; only the runtime packages are left out. Names: an
unknown `.only` name was silent and an unknown `.patch` name warned, a hand-written key outside
`dependencies` was shared as written, a raw literal defaulted to `singleton`/`strictVersion`
`false`, and a missing `shared` shared every dependency (D2, D3, D18, D45) → 5.0 one name check,
one defaults table, and a missing `shared` shares nothing. `packageInfo` on a shared key
replaced resolution for that key, and a reached one was never walked → 5.0 `custom`, a file with
no package around it, walked when reached; `packageJson` places a package outside
`node_modules`
Related: [Shared mappings](shared-mappings.md), [Shared cache](shared-cache.md),
[Mapping packages](mapping-packages.md), [Package resolution](package-resolution.md)
