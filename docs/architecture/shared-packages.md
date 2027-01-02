# Shared packages

[Docs](../README.md) › Architecture

## Rules

### The `shared` field

- `shared` is plain data: `{ packages, custom }`, both optional, no other key. `packages` maps a
  whole package name to its config. `fromPackageJson(from, base?)` is a builder around that object:
  `withNativeFederation` keeps it and reads nothing; normalize calls its `get(context)` when the
  build starts, and only then does it read its files, replay its calls and return the object,
  with each declared range written into `requiredVersion`. A hand-written object takes the same
  path through normalize.
- Without `shared` nothing is shared, with an info line. A `shared` that selects nothing, `{}`
  included, warns once.
- One shape check runs before any package is looked up: `shared`, its `packages` and `custom`, and
  each `packages` value must be plain objects, and a Map, an array, a primitive or a class instance
  is named for its kind. A package map directly in `shared` and a builder nested in `packages`
  throw. A Map as `shared` itself has a `get`, so it is taken for a builder; the error for its empty
  answer names the Map. A Promise (what a `get()` called in the config returns) throws in
  `withNativeFederation`.
- The 4.x forms `fromPackageJson(cfg)` without a file, `shareAll()`, `share()`, `.filter()`, a
  top-level `skip`, `packageInfo`, `includeSecondaries` and a subpath key throw, naming their v5
  form and the migration guide.
- An unknown option throws, naming the options that go there (`src/lib/config/check-config.ts`):
  those at the top, in `features`, `chunkFiles` and an `exposes` entry in `withNativeFederation`,
  which would drop them; those of a shared or mapping package in normalize, once the builders are
  read. Each check lists all it finds in one error, a line per option with up to three packages that
  set it, so a typo in the base cfg is one line. Removed 4.x options come first. An option set to
  `undefined` counts as left out. `features.denseChunking`, `denseExternals` and
  `synthesizeCjsExports` each warn that they were removed and are always on. `externals` must be an
  array.

### `fromPackageJson` and its calls

- `from` names one `package.json` file or several, relative to the workspace root (an absolute path
  works too); a dependency takes its range and its install from the first file that declares it, with
  a warning when a later one declares another range. A file that is not there throws, naming it; an
  empty list throws. `get()` reads the files on every call, so a second build in one process sees an
  edit, and a call without `{ workspaceRoot }` throws.
- The chain starts from every dependency but the runtime packages (`es-module-shims`,
  `@softarc/native-federation-orchestrator`, `@softarc/native-federation-runtime`,
  `vanilla-native-federation`): they load before the import map. An `.override` adds one back
  without a warning. Core has no other skip list; the walk leaves out what nothing imports.
- `get()` replays the calls in the order written, each on what the calls before it left: `.only`
  keeps the matching packages, `.skip` removes them, `.patch` merges into their config, and
  `.override` starts each package it names over from the defaults and puts it at the end, present
  before or not. `.only` and `.patch` never add; a name an earlier call removed is a silent no-op
  for them.
- A name in `.only`, `.skip` or `.patch` is a package key: it covers the key equal to it and the
  keys under it at a `/` (`'@angular'` covers `@angular/core`), and a `*` in it is literal text. An
  `.override` key covers only itself. `*` keeps its pattern meaning in `secondaries` and
  `externals`.
- A call's names are checked when it runs: a name in `.only`, `.patch` or `.override` must match a
  dependency of the files `from` names or a package an earlier `.override` added, removed since or
  not, else `get()` throws, naming the files. So an `.override` that places an undeclared package
  comes before the calls that name it. Of the `.skip` names only one with a `*` is checked:
  removing what is absent is what the others ask for. A hand-written key is not checked against any
  `package.json`.
- A call and a key name whole packages. A subpath in one throws, naming `secondaries.include` or
  `exclude` on its package. `.skip()` takes only strings; a RegExp or a function throws.

### Package config

- Config is per package, like an npm package, and every entry point listed or reached under it takes
  that config. A package is published as one unit: one `shared` record in `remoteEntry.json`, with
  each entry point's file under `entries`. Its chunks are listed by bundle in `chunks`, not on the
  record (see [Chunks](chunks.md)).
- Every input form starts from one defaults table: `singleton: true`, `strictVersion: true`,
  `requiredVersion: 'auto'`, `build: 'package'`. The base cfg of `fromPackageJson()` fills on top
  of it for every dependency; an `.override`, a hand-written key and a custom entry each start from
  the table alone. A field set to `undefined` is unset: it keeps the default, or what an earlier
  call set.
- `build` is `'package'`, a bundle of its own, or `'pool'`; anything else throws, naming the
  migration guide. `'all'` is for mappings only (see [Mapping packages](mapping-packages.md)).
- `platform` is the config's, one per build: setting it on a package, in any form, throws, naming
  the top-level field (see [Package resolution](package-resolution.md#platform)).
- `chunks` is a package's, default `true`; a top-level one throws. What the packages of a pool must
  agree on: see [Chunks](chunks.md).
- A package's `shareScope`, shared or mapping, is the effective one: normalize fills it from the
  top-level `shareScope` when the package sets none, so the record and every check read one field.
  An empty scope (unset or `''`) is the default scope and writes no field; under a top-level scope
  a package's `''` inherits it. `NormalizedFederationConfig.shareScope` stays the declared value.
- `preload: true` is published on the package's record. It asks the runtime to fetch the package,
  with the `eager` chunks of its bundle, once the import map is in place, before anything imports
  it. Other packages built in the same bundle are not fetched with it; `eager` also holds the chunks
  of those that set `preload` too. A host that preloads a package whose config does not set it gets
  no chunk hints, so only its entries come early. It is not part of the shared cache key, so
  toggling it hits a cached bundle and changes only the record and the bundle's row in `chunks`.

### Where a package is installed

- Normalize records each shared package's own `package.json` once, as `packageJson` on the
  normalized package: the install the declaring `package.json` sees, walking up from its folder, or
  the file `packageJson` places it at. A hand-written key without `packageJson` is
  looked up from the workspace root. Its entry points share it. Every later reader (versions, the
  entry file, the import scan, the linked-dep watch set and the cache key) reads that file.
- A key that is not installed throws, imported or not: leave a declared one out with `.skip`, or
  make one the host provides an external. Normalize drops the keys externals cover before it looks
  any up, with the externals-win warning, so such a package need not be installed.
- `packageJson` on an `.override` or a hand-written key places that package outside
  `node_modules` (vendored, a prebuilt checkout): it is resolved from the workspace root and must
  exist, so the package keeps its `exports`, its secondaries and its own version; a declared
  protocol value (`workspace:*`, `catalog:`) reads that version too. Such a key needs no
  declaration, and any call after it may name it; a later `.override` without `packageJson`
  unplaces it. In `.patch()` or the base cfg it throws: it would point every package the call names
  at one file. A package outside every `node_modules`, placed or linked, is watched and keyed on its
  content.
- Which file an entry point bundles follows the package's `exports` and the config's `platform`: see
  [Package resolution](package-resolution.md).

### Custom entries

- `custom` maps a key to one file with no package around it: `entryPoint` (resolved from the
  workspace root) and `version` (exact semver) are required, `esm` and `prune` optional, plus the
  package config fields. It is never looked up in `node_modules`. Any other field, `secondaries`,
  `requiredVersion` and `packageJson` included, throws.
- `.custom(map)` adds entries; a later call wins per name. The other calls neither see nor change
  them: `.skip` of one keeps it. A key equal to or under a package the calls left throws, since one
  specifier would be published twice; a name they removed, a runtime package included, is fine.
- A custom key is a package of its own, also when it reads like a subpath of an npm name. It is one
  file: an import of a subpath under it is bundled into its importer.
- A reached entry is walked from its `entryPoint`. One nothing reaches is pruned, unless it
  sets `prune: false`: then it is published, and what it imports is reached.

### Entry points

- `secondaries: { prune, glob, include, exclude }` on a package says which of its entry points are
  published. It is a plain object with those four keys, `prune` and `glob` booleans, `include` and
  `exclude` arrays of names; anything else throws, naming the package.
- A name is written in full, as in an import: `'rxjs/testing'`, and the package's own name for its
  main entry. Each `*` in it matches any characters, `/` included. A name with a leading dot (`'.'`,
  `'./testing'`) throws. `'rxjs/*'` is every entry point of `rxjs` but the main one.
- A pattern sees the whole name, the package's part too: `'*/testing'` leaves out the `testing` entry
  points of every package, `@angular/common/http/testing` included, and also a package called
  `@org/testing`. An import of that one fails the build, naming the exclude; a mapping of that name is
  bundled into its importer, without a message.
- Normalize lists the main entry, every explicit `exports` key whose target is a script, and with
  `glob: true` the script files under each wildcard export, sorted. The target is the one
  `exports` gives for the config's platform. A key without one is not listed, though an import of it
  can still be published (see [Strategy chain](package-resolution.md#strategy-chain)). A package
  without `exports` lists only its main entry; nothing crawls its folder.
- An exact `include` is listed too, and throws when it names another package, resolves to no file or
  is left out by the package's `exports`; a package without `exports` takes any file that resolves,
  as in Node. A pattern matches the listed entry points only; it lists nothing, so a wildcard export's
  files need `glob: true` (`{ glob: true, include: ['@angular/common/locales/*'] }`). A pattern
  that matches nothing warns, naming `glob: true`. An `include` that names one package therefore
  goes in a `.patch` of that package, not in the base cfg.
- `exclude` always wins and is never an error; an `include` an `exclude` matches is not checked. Nor
  is a name in `exclude`, since one in a base cfg may be meant for another package: `'testing'`
  names a package called testing, so on `rxjs` it leaves nothing out.
- `.patch` merges `secondaries` deeply: `prune` and `glob` replace, `include` and `exclude` union,
  the base cfg's value included.
- The walk decides what is published. A reached entry point is published unless excluded, listed or
  not (a subpath under a wildcard export, or of a package without `exports`); an `include`d one is
  published unreached; with `prune: false` every listed entry point of a reached package is
  published. A package nothing reaches is dropped. Each entry point published unreached is a
  starting point of the walk, so what it imports is shared too; it does not count as reached itself,
  so an `include` never makes `prune: false` publish the rest of a package nothing else reaches.
- To publish every declared package whether or not anything imports it, as
  `features.ignoreUnusedDeps: false` did in 4.x, put `secondaries: { include: ['*'] }` in the base
  cfg: `'*'` matches every listed entry point.
- A reached entry point that is not published is recorded on `FederationCache.unpublished`,
  outside every hash, with the first file or package folder that imports it and one reason:
  `excluded` (a `secondaries.exclude` forbids it), `unexported` (the package's `exports` does not
  export it) or `unresolved` (no file resolves it). It stays bare, and the bare-import check names
  the reason and the importer. `bareImports` lists every shared package by its name, which covers
  its subpaths, also when its main entry is not published or `exclude` leaves it no entry point.
- A type imported without `type` from a path that has only a declaration file is `unresolved`, but
  nothing is reported when the compile drops the import. An import with a query (`lib/x?raw`) is not
  published either. In your own code, import such a file by its path.

### The import scan

- The scan starts from the exposed modules and every file in the adapter's `entryPoints`,
  together with every entry published unreached (an `include`, a custom `prune: false`, a
  mapping's `include`). A starting file that does not exist throws; one in `entryPoints` also when
  nothing is shared. When something is shared and
  there is no starting file, the walk throws.
- It walks the analyzer's value imports from those files, and from each package it
  reaches. A bare import resolves as the build's tsconfig resolves it (`baseUrl`, package.json
  `imports`), and its `paths`. One that resolves into an installed package, or not
  at all, marks its package used: a value import, `require()` or one the compiler injects (`tslib`,
  `<jsxImportSource>/jsx-runtime`). A type import, a `/// <reference>` directive and every import
  of a `.d.ts` mark nothing and are not followed. Nor is an import of a file that
  is no script, such as a stylesheet, unless the analyzer resolves to it (`.vue`, when an adapter wraps the
  analyzer).
- The analyzer says which import is a type import: one written as a type. One that only looks unused
  is a value, since a framework's compiler may still use it.
- An import the analyzer resolves to a `.d.ts` is followed into the script it describes: the one
  beside it, else the one its nearest package.json resolves for the entry point whose types name it
  (`exports` with the platform below, else `module`, else `main`, else `index.js`; the last three
  also as a folder or without an extension). Core does this for every
  analyzer (`src/lib/utils/package/declaration-script.ts`). So a tsconfig `paths`
  alias into a built library (`dist/lib` with `index.d.ts` and `fesm2022/*.mjs`) marks what the
  library's script imports.
- Core reads a `#name` from the `imports` of the nearest package.json, by the rules of `exports`
  ([Package resolution](package-resolution.md)), so what a package reaches only behind its own `#name` is
  shared. In a shared package it does so before it asks the analyzer; in workspace code after, so an alias
  wins. A target that is no script or declaration, such as a stylesheet, is left to the bundler.
- Core resolves a `#name` and a `.d.ts` for the bundle the importing file is built into: a shared package for
  the config's `platform`, wherever it lies, and workspace code for the browser. An analyzer does not know
  the platform: it resolves workspace code with the `browser` condition.
- The walk stops at an external, so a package only an external imports is not marked used. A shared
  key an external matches is dropped before the walk, with a warning (see
  [Externals](externals.md)).
- Which install of a package the import scan reads: see
  [Package resolution](package-resolution.md#which-install-the-walk-reads).

### Versions

- `requiredVersion` is the one version input, and it gives the record both fields: `version`, what
  this build provides, and `requiredVersion`, the range it accepts. A package has one of each for
  all its entry points. `version` directly on a shared package or a mapping throws, naming
  `requiredVersion`.
- `version` is the installed one, read from the package's recorded `package.json` as semver
  normalizes it, unless `requiredVersion: { version }` overrides it; the record then publishes the
  override. A `package.json` without a version throws, naming the override, which builds such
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
    derives from the installed version, never the declared range.
- Every range, written or derived, must admit the record's `version` under plain
  `semver.satisfies`, as the runtime checks it, or the build fails, naming the key, the version
  and the range. A range derived from an override always does.
- A string semver cannot read (`'workspace:*'`, `'latest'`, `''`) throws, naming the key, and
  so do `range: 'minor'` and `'patch'`, naming `'^'` and `'~'`.
- A later `.patch` replaces `requiredVersion` whole, as it does every field but `secondaries`: a
  later object drops an earlier override, and `{ floor: false }` after `{ range: '^' }` gives `~`.
- A `custom` entry publishes its own `version`, normalized as semver reads it (`v1.2.3` gives
  `1.2.3`), with `~` on it, floored. Mapping packages resolve theirs the same way (see
  [Mapping packages](mapping-packages.md)).

## Why

- The runtime serves a shared singleton package as a whole, at one version. A remote that
  publishes the entry points of one package at different versions, or with different settings,
  runs its own copy of the whole package next to the shared one, with no error.
- A shared package's version names the bytes in its file, unless the config overrides it.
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

- Looking every declared package up from the workspace root: one installed only in an app's
  `node_modules` fails the build, and one the root also has is shared at the root's version while
  the app's own code runs another.
- A `*` pattern in a call name (`'@angular/*'`, 4.x): a bare scope already covers what sits under
  it, and a call takes keys, as the mapping builder does.
- Selection independent of call order (4.x: `.only` calls added up, an override survived every
  skip): no later call can take back an earlier one.
- Checking the calls' names against what all calls leave: a `.patch` before the `.override` that
  places its package was lost without a word, and a placed package a later call skips could not be
  named at all.
- A default skip list in core (4.x): it guesses which packages an app never loads, and a user cannot
  undo it. The walk leaves out what nothing imports.
- A top-level `skip` (4.x): a second place to leave something out, beside each builder's `.skip()`
  for packages and `secondaries.exclude` for entry points.
- `packageInfo` on a shared key (4.x): a file under a package's name, but without that package's
  `exports`. A bare file is a `custom` entry; `packageJson` places a whole package.
- `version` beside `requiredVersion` (4.x): with both set, one silently wins.
- `range: 'minor'` and `'patch'` (4.x): two more names for `'^'` and `'~'`, and `'minor'` is wrong
  for 0.x.
- Taking the version from the declared range: a range does not name the bytes, so an upgrade would
  keep serving old files under the old version.
- Publishing without the walk (`features.ignoreUnusedDeps: false`, 4.x): it also builds the entry
  points only Node loads, so a browser bundle needs Node built-ins left bare. An `include` publishes
  what nothing reaches, per package.
- One record per entry point (the 4.x default), or config per entry point: a host could take one
  package's entry points from different remotes, at different versions. The runtime serves the
  package as one unit.
- Counting type imports (4.x) and `/// <reference>` directives: a package or mapping reached only
  through them is published and never loaded.
- `includeSecondaries` (4.x): one field with four meanings, whose `false` bundled a reached
  secondary into its importer and so split a shared package.
- A `*` include that also lists the files under a wildcard export: a second lister beside `glob`,
  whose reach would depend on where the `*` sits.
- `secondaries` paths relative to the package: a mapping package needs full names, since its key need
  not relate to its entries' names, so one field would read in two ways.
- Crawling a package without `exports` for folders with a `package.json` (4.x): it publishes
  folders nothing imports as entry points and reads the disk on every normalize.

## Limits

- Pruning depends on the import scan. An entry point it misses but the output still imports is
  caught by the bare-import check, not served silently (see
  [Published imports](published-imports.md)). So is a runtime import an analyzer labels a type.
  A package it misses as a whole is bundled into its importers, without a message.
- An import that resolves to a `.d.ts` with no script beside it, and none its package.json names
  for it, is not followed: a package only that script imports is not marked used and is bundled
  into the importer, without a message. Publish it anyway with
  `secondaries: { include: ['<package>'] }` on it, or `prune: false` for every entry point of a
  reached package.
- A reached path that only a wildcard export covers, or of a package without `exports`, whose file is
  not there when the build starts stays unpublished until a restart. A linked package that is still
  being built can have one.
- Core corrects letter case in workspace files only. On a disk that ignores case, a package that
  imports its own files in the wrong case can have such a file read twice, and the script behind a
  `.d.ts` missed: what only that script imports is then not marked used.
- A `#name` that points to another package (`"#dep": "dep"`) is not followed: bundlers inline that package
  into the importer, also when it is shared. Import it by its own name.
- In workspace code the analyzer reads a `#name` first, and a compiler does not know conditions such as
  `module`: of `{ module, default }` it can give the `default` file, while the bundle takes the other.
  What only the `module` file imports is then not shared, and a subpath of a shared package fails the
  build. Publish it with `secondaries.include`.
- `prune: false` on a package with an entry point only Node can load (a `server` or `testing`
  entry that imports a Node built-in or an uninstalled optional peer) fails in the bundler. Leave
  that entry point out with `secondaries.exclude`.
- A tsconfig `paths` alias that gives an installed package another name (`@/kit` to
  `node_modules/kit`) does not mark that package used: its code is bundled into the importer. Import
  it by its own name. An alias to a package's own files or its `@types` does mark it.
- A hand-written key is looked up from the workspace root: one installed only in
  an app's `node_modules` needs `packageJson`.
- An override comes with a derived range only: a pinned version with an arbitrary range has no
  form. Write the range alone to keep the installed version.
- A prefix name such as `'lodash*'` has no bare equivalent; list the packages.
- A `custom` entry is keyed on its `version` and where its `entryPoint` lies, not on the file's
  content, and no watch set covers it: after an edit to the file, the shared cache keeps serving the
  old bundle until `version` changes or the cache folder is deleted.

Enforced by: `src/lib/config/with-native-federation.spec.ts`, `src/lib/config/check-config.spec.ts`,
`src/lib/config/from-package-json.spec.ts`, `src/lib/config/resolve-shared.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/build/assemble-federation-info.spec.ts`,
`src/lib/config/package-secondaries.spec.ts`,
`src/lib/config/discovery/published-packages.spec.ts`, `src/lib/config/select-packages.spec.ts`,
`src/lib/config/custom-dependencies.spec.ts`, `src/lib/config/placed-packages.spec.ts`,
`src/lib/core/rebuild-versions.spec.ts`,
`src/lib/config/discovery/walk.spec.ts`, `src/lib/config/discovery/walk-imports.spec.ts`,
`src/lib/utils/package/declaration-script.spec.ts`,
`src/lib/core/package-imports.real-bundler.spec.ts`,
`src/lib/core/output/validate-bare-imports.spec.ts`,
`src/lib/config/required-version.spec.ts`, `src/lib/core/cache/cache-persistence.spec.ts`
Issues: core#104, core#120, core#169, core#233, core#234, core#245
History: `shared` read while the config evaluated → 5.0 read when the build starts. A missing
`shared` shared every dependency → 5.0 nothing. A hand-written key defaulted `singleton` and
`strictVersion` to `false` → 5.0 `true`, as every form. A range its version did not satisfy was
published → 5.0 the build fails. Adapter `entryPoints` were scanned only without exposes → 5.0
always. What a package reached only behind its own `#name` was bundled into it → shared. An `exports`
key without a `default` or `import` target was not listed → 5.0 the target for the platform decides
Related: [Shared mappings](shared-mappings.md), [Shared cache](shared-cache.md),
[Mapping packages](mapping-packages.md), [Package resolution](package-resolution.md)
