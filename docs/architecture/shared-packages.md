# Shared packages

[Docs](../README.md) › Architecture

## Rules

- `shared` is plain data: `{ packages, custom }`, both optional, no other key. `packages` maps a
  whole package name to its config; no call history, no functions. `fromPackageJson(from, base?)`
  is a builder around that object: `withNativeFederation` keeps it and reads nothing; normalize
  calls `get({ workspaceRoot })` when the build starts, and only then does it read its files,
  replay its calls and return the object, with each declared range written into
  `requiredVersion`.
  A builder, what its `get()` returns and the same object written by hand take one path through
  normalize. A Promise as `shared` (what a `get()` called in the config returns) throws first in
  `withNativeFederation`, naming `.get()` as the cause. In normalize, one shape check runs before
  any package is looked up: `shared`, `shared.packages` and `shared.custom` must be plain objects
  (`shared` may also be a builder, and a `get()` must resolve to a plain object); a Map, an array,
  a primitive or a class instance is named for its kind. A package map directly in `shared`, a
  builder nested in `packages` and a `packages` value that is not a plain object throw too. `fromPackageJson(cfg)`
  without a file, `shareAll()`, `share()`, `.filter()`, a `packageInfo` field, an
  `includeSecondaries` field and a subpath key throw, naming their v5 form and the migration
  guide.
- An unknown option throws, naming the options that go there (`src/lib/config/check-config.ts`):
  those at the top, in `features`, `chunkFiles` and an `exposes` entry in `withNativeFederation`,
  which would drop them; those of a shared or mapping package in normalize, once the builders are
  read. Each check lists all it finds in one error, a line per option with up to three packages that
  set it, so a typo in the base cfg is one line. Removed 4.x options come first. An option set to
  `undefined` there counts as left out. `features.denseChunking`, `denseExternals` and
  `synthesizeCjsExports` each warn that they were removed and are always on; `$version`, on a declared
  config passed in again, is accepted in silence. `externals` must be an array.
- `custom` maps a key to one file with no package around it: `entryPoint` (resolved from the
  workspace root) and `version` (an exact semver version, not `'auto'`) are required, `esm` and
  `prune` optional, plus the package config fields. It is never looked up in `node_modules`, starts from the defaults table and publishes `~`
  on its `version`, floored. Any other field, `secondaries` and `packageJson` included, throws.
  `.custom(map)` adds entries; a later call wins per name. A key equal to or under a package the
  calls left throws, since one specifier would be published twice; a name
  they removed, a runtime package included, is fine.
- `packageJson` on an `.override` or a hand-written key places that package outside
  `node_modules` (vendored, a prebuilt checkout): it is resolved from the workspace root, must
  exist, and becomes the package's recorded `package.json`, so the package keeps its `exports`, its
  secondaries and its own version; a declared protocol value (`workspace:*`, `catalog:`) reads that
  version too. Such a key needs no declaration, and any call may name it while the result still
  places it: a later `.override` without `packageJson` unplaces it. Two keys of one package placed
  at different files throw. With no declared range and none set, `'auto'` takes `~` on its own
  version, floored, as it does for any key without a range. In `.patch()` or the base cfg it
  throws: it would point every package the call names at one file. A package outside every `node_modules`, placed or linked, is watched and keyed on its
  content.
- A reached `custom` entry is walked from its `entryPoint`. One nothing reaches is pruned, unless it
  sets `prune: false`: then it is published, and what it imports is reached.
- `get()` replays the calls in the order written, each on what the calls before it left: `.only`
  keeps the matching packages, `.skip` removes them, `.patch` merges into their config, and
  `.override` replaces a package's config and adds it at the end if it is missing. `.only` and
  `.patch` never add; a name an earlier call removed is a silent no-op for them.
- A name in `.only`, `.skip` or `.patch` is a package key: it covers the key equal to it and the
  keys under it at a `/` (`'@angular'` covers `@angular/core`), and a `*` in it is literal text
  (D58). So `'@angular/*'` matches no key, and each of the three throws it as a typo.
  `*` keeps its pattern meaning in `secondaries` and `externals`.
- The chain starts from every dependency but the runtime packages (`es-module-shims`,
  `@softarc/native-federation-orchestrator`, `@softarc/native-federation-runtime`,
  `vanilla-native-federation`): they load before the import map. An `.override` adds one back
  without a word. Core has no other skip list; the walk leaves out what nothing imports.
- `.skip()` takes package names; a RegExp or a function throws, naming the migration guide. A
  top-level `skip`, `[]` included, throws in `withNativeFederation`, naming each builder's
  `.skip()` (D46): the builder that declares a package is the one that leaves it out, and an entry
  point is left out with `secondaries.exclude`.
- A name in `.only`, `.patch` or `.override` must match a dependency of the files `from` names,
  or `get()` throws, naming them; a package the result places needs none. Of the `.skip`
  names only one with a `*` is checked: removing what is absent is what the others ask for. Nothing is checked against what
  earlier calls left. A hand-written key is not checked against any `package.json`.
- A call and a key name whole packages. A subpath in `.only`, `.skip` or `.patch`, and a subpath
  key in `.override` or a hand-written map, throws, naming `secondaries.include` or `exclude` on
  its package (D24).
- Without `shared` nothing is shared, with an info line. A `shared` that selects nothing, `{}`
  included, warns once.
- `fromPackageJson(from, base)` takes one `package.json` file or several, relative to the workspace
  root (an absolute path works too); a dependency takes its range and its install from the first
  file that declares it, with a warning when a later one declares another. A file that is not there
  throws, naming it; an empty list throws. `get()` reads the files on every call, so a second build
  in one process sees an edit, and a call without `{ workspaceRoot }` throws.
- Normalize records each shared package's own `package.json` once, as `packageJson` on the
  normalized package: the install the declaring `package.json` sees, walking up from its folder, or
  the file `packageJson` places it at. A hand-written key without `packageJson` is
  looked up from the workspace root. Its entry points share it. Every later reader (versions, the
  entry file, the import scan, the linked-dep watch set and the cache key) reads that file. A key
  that is not installed throws, imported or not (D54): leave a declared one out with `.skip`, or
  make one the host provides an external. Normalize drops the keys externals cover before it looks
  any up, with the externals-win warning, so such a package need not be installed.
- A shared package is published as one unit, not entry point by entry point: one `shared` record
  in `remoteEntry.json` (`$version: 'v5'`), with each entry point's file under `entries`. Shared
  mappings are published the same way. Its chunks are listed by bundle in `chunks`, not on the record
  (see [Chunks](chunks.md)).
- Config is per package, like an npm package, not per entry point. A shared package is one key,
  and every entry point listed or reached under it takes its config: a
  subpath key with a config of its own throws (D24). An entry point that only runs on Node is
  left out with `exclude`. Normalize holds `shared` by package, as it holds mappings: one record
  per selected package with its config, `packageJson`, `secondaries` and a custom
  entry's file, its entry points under `entryPoints` with only what may differ per entry point
  (`prune: false`). A package `exclude` leaves without an entry point keeps its record, and so
  does a reached package the prune publishes nothing of. A custom key is a package of its own,
  named by its key, also when it reads like a subpath of an npm name: it is not an entry point of
  that package.
- A mapping package is what its `entries` list in `sharedMappings.packages`; `fromTsConfig` gives
  every paths key a package of its own, and `.package()` groups entries (see
  [Mapping packages](mapping-packages.md)).
- `platform` is the config's, one per build: a package, a `.patch`, an `.override`, the base cfg,
  a hand-written key or a custom entry that sets one throws, naming the top-level field (D73; see
  [Package resolution](package-resolution.md#platform)).
- `chunks` is a package's, default `true`; the top-level one throws (D75). The packages of a pool
  must agree on it, an unset one counting as `true`, or the build throws. They must also agree on
  the effective `shareScope`. A `pool` label, with or without `build: 'pool'`, in two scopes warns:
  the runtime forms one pool per scope. A label that shared packages and mappings both use with
  `build: 'pool'` warns too: they are never built in one bundle (see [Chunks](chunks.md)).
- A package's `shareScope`, shared or mapping, is the effective one: normalize fills it from the
  top-level `shareScope` when the package sets none, so the record and every check read one field.
  An empty scope (unset or `''`) is the default scope and writes no field; under a top-level scope
  a package's `''` inherits it. `NormalizedFederationConfig.shareScope` stays the declared value.
- Every input form starts from one defaults table: `singleton: true`, `strictVersion: true`,
  `requiredVersion: 'auto'`, `build: 'package'`. The base cfg of `fromPackageJson()` fills on top
  of it for every dependency; an `.override` and a hand-written key each start from the table
  alone. A field set to `undefined` is unset: it keeps the default, or what an earlier call set.
  Every package resolves its `requiredVersion` and `version` one way, whichever call put it there
  or whether it was written by hand (D26).
- `build` is `'package'`, a bundle of its own, or `'pool'`; anything else throws, naming the
  migration guide. `'all'` is for mappings only (see [Mapping packages](mapping-packages.md)).
- An `.override` starts the package it names over from the defaults and adds it if absent; it never
  touches another package whose name starts with it.
- Which file an entry point bundles follows the package's `exports` and the config's `platform`: see
  [Package resolution](package-resolution.md).
- `secondaries: { prune, glob, include, exclude }` on a package says which of its entry points are
  published; paths are relative to the package, written without `./` (a leading `./` is
  stripped, `'./'` is `'.'`, the main entry), and `*` matches any characters, `/` included.
  Normalize lists the main entry, every explicit `exports` key whose target is a script, and with
  `glob: true` the script files under each wildcard export, for the condition the config's
  platform picks, sorted. A package without `exports` lists only its main entry; nothing crawls
  its folder (D7). An exact `include` path is listed too and must resolve as Node resolves the
  import (an explicit key, or a wildcard export whose target file exists), else normalize throws.
  A pattern matches the listed entry points only; it lists nothing, so a wildcard export's files
  need `glob: true` (`{ glob: true, include: ['locales/*'] }`, D52). A pattern that matches
  nothing warns, naming `glob: true`. `exclude` always wins and is never an error; an `include`
  path an `exclude` matches is not checked. An exact `exclude` path that starts with the
  package's own name and does not exist warns (`'rxjs/ajax'` on `rxjs`); no other path is checked,
  since one in a base cfg may be meant for a package this project does not share.
  Every listed entry point takes its package's config.
  `.patch` merges `secondaries` deeply: `prune` and `glob` replace, `include` and `exclude` union,
  the base cfg's value included. `secondaries` is a plain object with no keys but those four,
  `prune` and `glob` booleans, `include` and `exclude` arrays of strings; anything else throws,
  naming the package.
- The walk decides what is published, whenever anything is shared. A reached entry
  point is published unless excluded, listed or not (a subpath under a wildcard export, or of a
  package without `exports`, D21); an `include`d one is published unreached; with
  `prune: false` every listed entry point of a reached package is published. A package nothing
  reaches is dropped. Each entry point published unreached is a starting point of the walk, so
  what it imports is shared too; it does not count as reached itself, so an `include` never makes
  `prune: false` publish the rest of a package nothing else reaches. To publish every declared
  package whether or not anything imports it, as `features.ignoreUnusedDeps: false` did in 4.x,
  put `secondaries: { include: ['*'] }` in the base cfg: `'*'` matches every listed entry point.
- A reached entry point that is not published is recorded on `FederationCache.unpublished`,
  outside every hash, with the first file or package folder that imports it and one reason:
  `excluded` (a `secondaries.exclude` forbids it), `unexported` (the package's `exports` does not
  export it) or `unresolved` (nothing resolves it, such as a subpath of a custom entry). It
  stays bare, and the
  bare-import check names the reason and the importer: `bareImports` lists every shared package by
  its name, which covers its subpaths, also when its main entry is not published or `exclude`
  leaves it no entry point (D48).
- The import scan starts from the exposed modules and every file in the adapter's `entryPoints`,
  together with every entry published unreached (an `include`, a custom `prune: false`, a
  mapping's `include`); a starting file that does not exist throws, naming `entryPoints` when it
  comes from there, also when nothing is shared. With none of these, the walk throws.
- The import scan walks the navigator's value imports from those files, and from each package it
  reaches. A bare import resolves as the build's tsconfig resolves it (`baseUrl`, package.json
  `imports`), with the alias file's `paths`. One that resolves into an installed package, or not
  at all, marks its package used: a value import, `require()` or one the compiler injects (`tslib`,
  `<jsxImportSource>/jsx-runtime`). A type import, a `/// <reference>` directive and every import
  of a `.d.ts` mark nothing and are not followed, nor is an asset import (`'pkg/theme.css'`).
  Which import is a type import is syntax only: `import { type C, D }` is a value import, and so
  is `import { type B }` under `verbatimModuleSyntax`, or under `importsNotUsedAsValues`
  `preserve` or `error` on TypeScript 5.0–5.4. In an installed `.js`, `.mjs` or `.cjs` file a
  type import (Flow) may count as a value import.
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
  [Package resolution](package-resolution.md#which-install-the-walk-reads).
- `preload: true` on a shared package is published on its record as `preload`. It is not part of
  the shared cache key, so toggling it hits a cached bundle and changes only the record and the
  bundle's row in `chunks`. It asks
  the runtime to fetch the package, with the `eager` chunks of its bundle, once the import map
  is in place, before anything imports it. Other packages built in the same bundle are not fetched
  with it; `eager` also holds the chunks of those that set `preload` too. A host that preloads a
  package whose config does not set it gets no chunk hints, so only its entries come early. Like the
  rest of the package config, it comes from the package's main entry.

### Versions

- `requiredVersion` is the one version input, and it gives the record both fields: `version`, what
  this build provides, and `requiredVersion`, the range it accepts. A package has one of each for
  all its entry points. `version` directly on a shared package throws,
  naming `requiredVersion` (D23).
- `version` is the installed one, read from the package's recorded `package.json` as semver
  normalizes it, unless `requiredVersion: { version }` overrides it; the record then publishes the
  override (D63). A `package.json` without a version throws, naming the override, which builds such
  a package. The declared range is never a version.
- A session that outlives an install, or a linked library's watch build, still publishes the version
  its code has: the normalized package keeps what the config asked for, and each run of the shared
  bundles settles both fields first and stores them with its files. While no shared bundle runs, code
  and version both stay as they were. Normalize settles them too, only to refuse a config early. The
  entry points and the declared range are those of `init`, so a new one needs a restart.
- `requiredVersion` is one of:
  - `'auto'`, the default: the declared range when the version fits it, else `~` on the version,
    floored. So a protocol value (`catalog:`, `workspace:`, `npm:`, `file:`), a version outside the
    declared range and a key nothing declares take the `~`. `get()` writes `'auto'` as
    `{ declared }`, and normalize, which reads the version, settles it.
  - A semver range, kept as written (trimmed). An exact string (`'17.3.5'`) is an exact range,
    not an override.
  - `{ version, range, floor }`: a range derived from the version. `range` is `'exact'`, `'^'` or
    `'~'` (the default); `floor` (default `true`) zeroes the parts the range lets float: 17.3.5
    gives `~17.3.0` and `^17.0.0`, 0.14.2 `^0.14.0`, 0.0.7 `^0.0.7`, and with `floor: false`
    `~17.3.5` and `^17.3.5`. A prerelease keeps its tag (`~18.0.0-rc.1`). `version` unset, `''`
    or `'auto'` is the installed version; anything but an exact version throws. `{ range }`
    derives from the installed version, never the declared range (D60).
- Every range, written or derived, must admit the record's `version` under plain
  `semver.satisfies`, as the runtime checks it, or the build fails, naming the key, the version
  and the range (D16). A range derived from an override always does.
- A string semver cannot read (`'workspace:*'`, `'latest'`, `''`) throws, naming the key (D62), and
  so do `range: 'minor'` and `'patch'`, naming `'^'` and `'~'`.
- A later `.patch` replaces `requiredVersion` whole, as it does every field but `secondaries`: a
  later object drops an earlier override, and `{ floor: false }` after `{ range: '^' }` gives `~`.
- A `custom` entry publishes its own `version`, normalized as semver reads it (`v1.2.3` gives
  `1.2.3`, D65), with `~` on it, floored. Mapping packages resolve theirs the same way (see
  [Mapping packages](mapping-packages.md)).

## Why

- The runtime serves a shared singleton package as a whole, at one version. A remote that
  publishes the entry points of one package at different versions, or with different settings,
  runs its own copy of the whole package next to the shared one, with no error.
- A shared package's version names the bytes in its file, unless the config overrides it. A
  declared mapping package publishes one version for all its libraries instead (see
  [Mapping packages](mapping-packages.md)).
- A record whose range its own version fails is broken at runtime, so the build fails first.
- The declared range is what was asked for, not what was built against: a linked library built in
  watch mode carries a version no release range admits (`0.0.0-watch+<time>`), and an override in the
  package manager installs outside it. A range on its own version lets the app start, and with
  `strictVersion` keeps the runtime from handing it a copy of another release line. Only a range the
  config sets is a promise the version must keep.
- A derived range names the release line the build was made against, not the patch it happened
  to install, so remotes that installed different patches still share.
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

- A `platform` per shared package or custom entry: it only let one remote mix runtimes, a
  mistake no runtime loads (follow-ups/09). A browser-only package in a node remote is skipped,
  or built in a second build.
- A top-level `chunks` beside the per-package one: two places for one bundle setting, with a
  fallback rule between them (follow-ups/09).
- A recorded call log in `shared` (`{ base, ops, projectPaths }`, 5.0 prereleases up to next.2),
  replayed in normalize: the config object held the call history, a hand-written map took a second
  path that skipped the version rules, and an adapter could not tell what a config shares without
  replaying it. The helper replays its calls in `get()`; normalize sees one object.
- Looking every package up from the workspace root (up to next.3): a package installed only in an
  app's `node_modules` failed the build, and one the root also had in the range was shared at the
  root's version while the app's own code ran another.
- A `*` pattern in a call name (`'@angular/*'`, 4.x and next.2): a call takes keys, as a mapping
  builder does, and a bare scope already covers what sits under it (D58).
- `build: 'package'` only without a base cfg: a passed base, an `.override`, a hand-written key and
  a custom entry fell into one combined bundle, so one config built two ways by its form. The
  defaults table sets it for every form instead (D12).
- Selection independent of call order (4.x): `.only` calls unioned and an override bypassed every
  filter and skip, so no later call could take back an earlier one, and a patch on an overridden
  package was dropped with a warning.
- A default skip list in core (`DEFAULT_SKIP_LIST`, with RegExp and function entries): it had to
  guess which packages an app never loads, one entry (`'tslib/'`) never matched, and a user could
  not undo it. The walk leaves out what nothing imports; only the runtime packages, which must load
  before the import map, stay out by default.
- A top-level `skip` (4.x): one list of names, applied to both builders' output by key, so it
  dropped a shared entry point beside `secondaries.exclude` and had to be applied again to mappings
  after each wildcard expansion. Each builder's `.skip()` removes whole packages; `secondaries`
  covers entry points.
- `packageInfo` on a shared key (4.x): it pointed a dependency at a file but kept its package's
  name, version lookup and secondaries, so a reached one was never walked and a vendored package
  lost its `exports`. A bare file is a `custom` entry; a package outside `node_modules` keeps its
  package.json through `packageJson`.
- `version` as the version input with `requiredVersion` as a deprecated alias (proposed for
  5.0): with both set, one silently wins, so the 4.x pair `{ version, requiredVersion }`
  would publish something else with no warning. A removed field throws instead.
- `range: 'minor'` and `'patch'`: two names for `'^'` and `'~'`, and `'minor'` is wrong for 0.x.
- Publishing without the walk (`features.ignoreUnusedDeps: false`, 4.x): every declared package
  and every listed entry point was published and built, so a browser bundle needed the Node
  built-ins left bare for the entry points only Node loads, and a mapping's `*` entry published
  nothing. `secondaries.include` publishes what nothing reaches, per package, or for every
  package with `include: ['*']` in the base cfg.
- Taking the version from the declared range in `package.json`: a range does not name the bytes,
  so an upgrade would keep serving old files under the old version.
- One record per entry point (`features.denseExternals: false`, the 4.x default): a host could
  take one package's entry points from different remotes, at different versions.
- Splitting entry points with different config into records that share a `packageName` (4.x dense
  records): the runtime serves the package as one unit, so the split records only looked
  independent.
- A normalized config per entry point, aligned to its package's afterwards with a warning: every
  reader inferred the package from the specifier, and once subpath keys throw (D24) only two
  custom keys under one package name could still differ.
- Grouping custom keys under the npm name their key spells: the package fields of every key but
  one were dropped silently, though a custom key is no entry point of that package.
- Preloading a package once any of its entry points sets `preload` (4.x): a second rule for one
  field, where the package config already says which entry point decides.
- Counting type imports (4.x) and `/// <reference>` directives: a package or mapping reached only
  through them is published and never loaded.
- `includeSecondaries` (4.x): `true`, `false` or `{ skip, resolveGlob, keepAll }` meant four
  things, and `false` bundled a reached secondary into its importer, splitting a shared package.
  `secondaries` states what a package publishes once; a reached entry point is published or
  forbidden with `exclude`.
- A `*` include that also listed the files under each wildcard export its text before the `*`
  reached (D52): a second lister beside `glob`, whose reach depended on where the `*` sat.
  `glob` lists; `include` only says what is published unreached.
- Crawling a package without `exports` for folders with a `package.json` (4.x, D7): it published
  folders Node never resolves as entry points and read the disk on every normalize.
- A subpath key with a config of its own (4.x, D24): config is per package, so an entry point is
  chosen with its package's `secondaries`.
- Scanning the adapter's `entryPoints` only when nothing is exposed (4.x): in a remote that also
  exposes modules, a package only the app's own entry imports was pruned and bundled into it
  instead of shared.
- Walking into externals (4.x): what only an external imports was shared, for code the host
  provides.

## Limits

- Pruning depends on the import scan. An entry point it misses but the output still imports is
  caught by the bare-import check, not served silently (see
  [Published imports](published-imports.md)). So is a runtime import a navigator labels a type.
  A package it misses as a whole is bundled into its importers, without a message.
- An import that resolves to a `.d.ts` with no script beside it, and none its package.json names
  for it, is not followed: a package only that script imports is not marked used and is bundled
  into the importer, without a message. Publish it anyway with `secondaries: { include: ['.'] }`
  on it, or `prune: false` for every entry point of a reached package.
- `prune: false` on a package with an entry point only Node can load (a `server` or `testing`
  entry that imports a Node built-in or an uninstalled optional peer) fails in the bundler. Leave
  that entry point out with `secondaries.exclude`.
- A tsconfig `paths` alias that points a package name into `node_modules` reads as a workspace
  file when the install is hoisted, so the package is not marked used; with a linked install
  (pnpm) the resolved file lies outside the alias target and the package is marked used, as on
  4.x.
- A hand-written key is looked up from the workspace root: one installed only in
  an app's `node_modules` needs `packageJson`.
- An override comes with a derived range only: a pinned version with an arbitrary range has no
  form. Write the range alone to keep the installed version.
- A prefix name such as `'lodash*'` has no bare equivalent; list the packages.
- A `custom` entry is keyed on its `version` and where its `entryPoint` lies, not on the file's
  content, and no watch set covers it, as with 4.x `packageInfo`: after an edit to the file, the
  shared cache keeps serving the old bundle until `version` changes or the cache folder is deleted.

Enforced by: `src/lib/config/with-native-federation.spec.ts`, `src/lib/config/check-config.spec.ts`,
`src/lib/config/from-package-json.spec.ts`, `src/lib/config/resolve-shared.spec.ts`,
`src/lib/config/package-config.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/build/assemble-federation-info.spec.ts`,
`src/lib/config/package-secondaries.spec.ts`,
`src/lib/config/discovery/published-packages.spec.ts`, `src/lib/config/select-packages.spec.ts`,
`src/lib/config/custom-dependencies.spec.ts`, `src/lib/config/placed-packages.spec.ts`,
`src/lib/core/rebuild-versions.spec.ts`,
`src/lib/config/discovery/walk.spec.ts`, `src/lib/config/discovery/walk-imports.spec.ts`,
`src/lib/typescript/navigator.spec.ts`,
`src/lib/core/output/validate-bare-imports.spec.ts`,
`src/lib/config/required-version.spec.ts`, `src/lib/core/cache/cache-persistence.spec.ts`,
`src/lib/core/characterisation.spec.ts` (D1, D2, D3, D4, D5, D6, D7, D12, D13, D16, D21, D23, D24,
D26, D27, D39, D41, D42, D43, D44, D45, D46, D47, D48, D54, D58, D60, D61, D62, D63, D64,
D65, D68, D69, D70, D71)
Issues: core#104, core#120, core#169, core#233, core#234, core#245
History: one record per entry point, dense records opt-in with `features.denseExternals` → 5.0
dense records only, the flag removed → 5.0 one config per package, taken from its main entry;
an entry point set apart warns instead of splitting the record → 5.0 a subpath key throws, and a
custom key is a package of its own. Import scan: adapter `entryPoints`
only without exposes, type imports counted → 5.0 exposes and `entryPoints` together, value imports
only → 5.0 the walk stops at externals; a shared key an external matches is dropped with a
warning. Declaration: `shareAll()`/`share()`/`fromPackageJson().get()` read package.json files while
the config evaluated, through a process-global config context, several spreads unioning (D27); the
scan opened a shared package from the workspace root while its version and entry came from the
adapter's `packageJson` folder (D43) → 5.0 `shared` is plain data read at build start, one
`package.json` per package recorded in normalize, several folders in one `fromPackageJson()` call. Selection: `.only` calls unioned,
an override bypassed every filter and skip, a patch on an overridden package was ignored, and a
default skip list with RegExp and function entries dropped build and type packages (D5, D6, D13,
D44) → 5.0 the calls apply in the order written; only the runtime packages are left out. A
top-level `skip` dropped matching shared keys, entry points and mappings (D46) → 5.0 it throws;
each builder's `.skip()` leaves a package out. Names: an
unknown `.only` name was silent and an unknown `.patch` name warned, a raw literal defaulted to
`singleton`/`strictVersion` `false`, and a missing `shared` shared every dependency (D2, D3, D45)
→ 5.0 one name check,
one defaults table, and a missing `shared` shares nothing. `packageInfo` on a shared key
replaced resolution for that key, and a reached one was never walked → 5.0 `custom`, a file with
no package around it, walked when reached; `packageJson` places a package outside
`node_modules`. Secondaries: `includeSecondaries` with four meanings, a folder crawl for a package
without `exports`, wildcard exports listed only with `resolveGlob`, a subpath key with its own
config, and `false` bundling a reached secondary into its importer (D6, D7, D21, D24) → 5.0
`secondaries: { prune, glob, include, exclude }`, merged deeply by `.patch`; a reached entry
point is published or recorded as unpublished with its reason. Normalized `shared`: a config per
entry point, aligned to its package's with a warning → 5.0 one record per package, its entry points
under `entryPoints`. Reading: `fromPackageJson()` recorded `{ base, ops, projectPaths }` that
normalize replayed, each package looked up from the folder declaring it, a hand-written key shared
as written and checked against the root's dependencies, a `*` in a call name a pattern (D26)
→ 5.0 `fromPackageJson(from, base)` reads its files in `get()`, which normalize calls; `shared` is
one plain object; every key is looked up from the workspace root and takes one version path, and
one that is not installed throws (D26, D54); call names are keys, `*` literal (D58) → 5.0 a
declared package is looked up from the folder declaring it again. The
walk: `features.ignoreUnusedDeps: false` skipped it and published every declared package, with
the Node built-ins left bare in a browser shared bundle (D8) → 5.0 the walk always runs, and the
flag throws. Versions: a written `version` was a fallback behind the installed one, and
`requiredVersion: { version }` reached only the range; `{ range }` applied to the declared range,
unfloored; a value semver cannot read published `~` on the installed version, and `''` meant
`'auto'`; a protocol value over an install without a version was published as the range; a range
was published whether or not the version satisfied it; the declared range was a last resort for
the version, with a warning; a pinned version for a vendored copy was rejected in favour of
`packageJson`; each entry point's record read its version from its own `package.json`, aligned to
the main entry's at assembly; a custom entry published its version as written (D16, D23, D60,
D61, D62, D63, D65) → 5.0 `requiredVersion` is the one input, its `{ version }` overrides the
record's version, every range must admit it, and a package has one version for all its entry
points. A version outside the declared range failed the build → 5.0 `~` on that version. A version
was read once per `init`, so an upgrade during a session published new code under the old one → 5.0
read again before the bundles run.
Scope: the top-level `shareScope` was applied only to records, so a package inheriting it and one setting it named two pool bundles (D68) → 5.0 normalize fills each package's scope.
Platform: a key, then a package or custom entry, set its own, the top-level one a default → 5.0
one platform per build, a per-package one throws (D73). Chunks: a top-level `chunks` set the
exposed bundle and every package that set none → 5.0 per package, default `true`, the top-level
one throws (D75)
Related: [Shared mappings](shared-mappings.md), [Shared cache](shared-cache.md),
[Mapping packages](mapping-packages.md), [Package resolution](package-resolution.md)
