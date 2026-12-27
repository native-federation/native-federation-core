# Mapping packages

[Docs](../README.md) › Architecture

## Rules

- `sharedMappings` is `{ packages }`: each key a package, each value its config plus `entries`,
  a map of specifier (or a pattern with one `*`) to a path relative to the workspace root with the
  same `*`. A package is what its `entries` list: membership is explicit, the counterpart of
  `exports` for an npm package. `secondaries` (full names) says which of them it publishes.
- A package publishes by the rule of a shared package: a reached entry is published, `exclude`
  always wins, an `include` is published unreached, and `prune: false` publishes every listed entry
  once one is reached. It lists its literal entry keys and, with `glob: true`, the matches of its
  `*` entries on disk, each named by the one lookup and read by the walk's rule: the module its path
  names (a file, the file without its extension, or a folder's index). An entry that names no
  module, a missing path or a declaration, is left out. An exact `include` is a forced resolve: the
  lookup must give it an entry of its own package that names a module, else "Could not resolve
  '<name>' in mapping package '<package>'."; a `glob` over a `*` entry that lists no entry point (no
  file, or only non-barrel files) throws, naming the index file or dropping `glob` as the way out.
  An `include` with a `*` lists nothing; it only matches what is listed or reached. An `include` an
  `exclude` matches is not resolved.
- A literal packages key is one package, with one config and one version, whatever its entries
  are named. A `*` packages key is exhaustive: every specifier one of its entries yields is a
  package of its own, with the key's config.
- One lookup gives a specifier its entry: an equal key, else the `*` key with the longest text
  before the `*`, else the key listed first, over the entries of every package. That is
  TypeScript's `paths` rule over one `paths` map split into packages. The entry's package owns
  the specifier.
- `fromTsConfig(from, base)` writes the object from the tsconfig's `paths` when normalize calls
  its `get({ workspaceRoot })`: one package per key, its first target, `base` on each. Its calls
  take package keys, as `fromPackageJson`'s do: a name covers the key equal to it and the keys
  under it at a `/`, and a `*` in a name is literal text. `.only`, `.skip` and `.patch` keep,
  remove or configure keys; `.patch` merges `secondaries` deeply.
- `.package(name, cfg)` moves every entry at or under `name` still in the state into one package
  `name`, in call order: the package starts from the base with `cfg` patched on, and earlier
  configs of the moved entries are dropped. An outer `.package` written later takes an inner one
  in; an inner one written later carves its entries out, again from the base.
- A call takes whole packages: a name inside a package (a member, or a name a `*` entry yields)
  throws, naming a paths key of its own as the way to keep it apart, the package, and
  `.patch(['<package>'], { secondaries: { exclude: ['<name>', '<name>/*'] } })` to leave it out.
  `.package()` groups paths keys; it does not carve a library out of a `*` key, so `.package()` of
  a name a `*` key yields throws, naming a paths key of its own.
  A `.only`, `.patch` or `.package` name that no paths key yields throws as a typo, naming the
  tsconfig; `.skip` of such a name is silent. `.package` refuses a name that is no package name
  (`@org`, a `*`).
- Normalize checks the object, written by hand or by the helper, the same way and never against a
  tsconfig: `entries` required and non-empty, at most one `*` per key and per path, a `*` key's path
  with a `*` (else every name it matches would load one file), one entry key in one package only, no
  field a mapping cannot take (`platform`, as a mapping is built for the browser, `packageJson`,
  `entryPoint`, `packageInfo`, `includeSecondaries`), `build` only `'package'`, `'pool'` with a
  `pool` label, or `'all'`. An unknown option on a mapping package throws as on a shared one (see
  [Shared packages](shared-packages.md)).
- Every mapping package publishes under its own name, npm-style or not; a name fails the build
  only when it is not a barrel or a URL would not keep it a bare key (see
  [Published imports](published-imports.md)).
- `build` says which bundle a mapping package is built in (names: see [Chunks](chunks.md)). Each
  package keeps its own record, version and config in any of them.
  - `'package'`, the default, is a bundle of its own, so `@org/ui/kit` and `@org/ui-kit` build apart.
  - `'pool'` builds the mappings of one `pool` label in one bundle, as for shared packages: they
    must agree on `shareScope`, and the runtime treats them as one family.
  - `'all'` on any mapping builds every mapping that sets no `build` in one bundle; set it on the
    `fromTsConfig` base. An explicit `'package'` or `'pool'` keeps a mapping out.
    `chunks` in `remoteEntry.json` shows it when the bundle has a row, `bundle` in `nf-graph.json`
    always. Normalize fills it in from the declared packages, before the prune, so removing the last
    import of the library that sets it does not regroup the others.
- A `pool` label without `build: 'pool'` is published and builds nothing together.
- A mapping record is an ordinary shared record, with `entries` and, when the config sets it,
  `preload`; its chunks are in the row of its bundle (see [Chunks](chunks.md)).
- Packages that hold shared state and depend on each other are coupled explicitly: as one package,
  with `.package()` for keys at or under one package name, else as one hand-written packages key; or
  as a pool, when each keeps its own version and config. Core never infers coupling.
- The normalized `sharedMappings` holds one record per package: the config without `entries` and
  `secondaries`, and `entryPoints` as specifier -> file, the shape of the package's record in
  `remoteEntry.json`. Nothing in it but `entryPoints` is absolute, so output names do not depend
  on the workspace root.
- Every mapping package has a version: `requiredVersion: { version }`,
  else its explicit `version`, else the first `package.json` with a `version` from its source
  entry's file up to the workspace root. Each must be an exact version, or the build fails,
  naming the package. The source entry is the one named like the package, else the first listed.
  A package with none fails the build, naming it and the `.patch` that sets one:
  `.patch(['<package>'], { version })`, or the `*` key for a package one yields, written after
  any `.package()` that groups it. `strictVersion: false` only relaxes the runtime check.
- Its `requiredVersion` is resolved along with it, as a shared package's is (see
  [Shared packages](shared-packages.md#versions)), with no declared range: `'auto'` takes `~` on
  the version, floored (`1.2.3` gives `~1.2.0`, D17).
- Normalize resolves both only to refuse a config early; the normalized package keeps what the
  config asked for. Each `remoteEntry.json` resolves them again, after its bundles are built.
- A package of several entries has one config by construction, and its libraries publish the
  source entry's version, whatever their own `package.json` files say.

## Why

- A package is published as one unit (see [Shared packages](shared-packages.md)). For mappings
  only the user knows which libraries form one package, so the object says it: a name inferred
  from npm naming grouped independent libraries, and paths keys alone split one library that
  the tsconfig lists as several exact keys.
- An object of plain data is what a hand-written config, a helper and a cached config module all
  produce, so normalize has one path and no call history to replay.
- Names as package keys make `fromTsConfig` read like `fromPackageJson`; a name inside a package
  would configure part of a unit that is published whole.
- `secondaries` means on a mapping package what it means on a shared one, so one rule decides
  both. Only `glob` reads the disk, so a build without it never globs a source tree; an exact
  `include` names its file through the lookup instead. Published entries seed the walk, since one
  that imports another mapping by name needs that mapping published too (core#135).
- `'all'` is for an adapter that starts a compilation per bundle, where a bundle per mapping costs
  a compilation per mapping. A pool is the wrong tool for that: the runtime takes its members
  together, so one member at another version can load another copy of the whole set.
- A record without a version cannot be negotiated by the runtime. Resolving it in normalize gives
  every entry of a package the same one and fails before anything is built.

## Rejected

- `includeSecondaries: { keepAll, resolveGlob }` (4.x) and its interim reading on `secondaries`
  (any `include` kept every entry of its package): a keep flag on the package instead of a name in
  the list, and a `*` entry kept without `glob` warned and was pruned.
- Reading a `*` key's folder whenever its bare name is included: a second listing trigger beside
  `glob`.
- `mappingsFromWorkspace()` and the 4.x array (`'@org/*'`, `[patterns, cfg]`, `{ package }`):
  patterns selected tsconfig keys, the first matching pattern's config won, and a declared
  `.package()` prefix was the package whatever the call order. It throws, naming `fromTsConfig`.
- `.package()` as an order-free pre-pass whose config outranked every pattern (core#214): a later
  call could not change it, and a carve-out inherited the outer package's config.
- A `declared` flag on the normalized package, to prefer a `.package()` specifier when two share a
  file: two specifiers on one file throw instead.
- Grouping undeclared mappings under their npm-style name (`@scope/name`, 4.x): independent
  libraries such as `@org/ui/table` and `@org/ui/button` published one `@org/ui` record when they
  agreed, and two `@org/ui` records at different versions when they did not.
- `features.mappingVersion` (4.x): off, it published `version: ''`. It throws now; the fix is a
  version.
- Reading the version per entry while writing each record (4.x): the entries of one package could
  publish different versions, and a missing version showed only as an empty record.
- Failing the build when the libraries of one package read different versions (core#215): the
  user made them one package, so it has one version.
- tsconfig `paths` keys as package identity alone: tools that write one exact key per entry point
  would split one library into packages served from different remotes.

## Limits

- Key order is JS property order (integer-like keys first) when two keys tie, crossing `*` entries
  included.
- `.package(n)` beside a catch-all with no `n/*` key moves only `n`: each `n/<x>` stays its own
  package through the catch-all.
- `.skip(n)` removes the key `n` only, so a remaining `*` entry that yields `n` still makes it a
  mapping, as does `.only` with a `*` name for the literal keys it drops. Leave it out with
  `.patch(['<* key>'], { secondaries: { exclude: ['<n>', '<n>/*'] } })`, written after any
  `.package` above that entry or in its cfg, since `.package` starts from the base.
- A hand-written literal packages key need not relate to its entries' names; it only names the
  bundle, the record and messages.
- Code two mapping packages share by relative import is copied into each package's bundle and runs
  once per copy. Give the shared code a paths key of its own, or make them one package.
- In one bundle, `'all'` or a pool, with splitting on, such code is one chunk, so the libraries of
  one build share its instance. `'all'` is no way to share state: the runtime may still take one of
  the mappings from another remote, with a copy of its own.
- In such a bundle the files the libraries share can run before the libraries themselves. A shared
  file that imports a library by a relative path, or relies on something a library sets up at load,
  can then use it too early. The build is green, but the page reads `undefined` or throws, for
  example `Class extends value undefined is not a constructor or null` or
  `Cannot access 'x' before initialization`. It can depend on which library loads first.
  - When a file of no library imports one of them: keep the library it imports out with
    `build: 'package'`. Keeping only another one out may not help. With `chunks: false` and several
    entry points neither does (see [Mapping imports](mapping-imports.md#limits)).
  - When libraries need each other, and one imports a file of another by a relative path:
    `build: 'package'` does not help, as their bundles then wait for each other. This also happens
    with a bundle per package, the default. Make them one package, named after one of its entries;
    every import name stays:

    ```js
    packages: {
      '@org/a': { entries: { '@org/a': 'libs/a/index.ts', '@org/b': 'libs/b/index.ts' } },
    }
    ```

    They then share one version and one config, and every remote must group them the same way.
    A file that needs something a library sets up at load must still import that setup itself.
- A save in one mapping rebuilds the whole bundle it is in, so `'all'` can slow down saves for an
  adapter that does not compile per bundle. `build: 'package'` keeps a heavy library out.
- `.package` refuses a one-segment name; a hand-written object may use one (`'@org'`).
- A catch-all `'*'` paths key yields every name, so beside it every name is inside package `'*'`
  and `.skip` of an unknown name throws. Write `.skip(['*'])` first when the catch-all is not a
  library to share.
- `prune` on a `*` package is inert: each match is a package of its own, reached only by itself.
  `glob` on a package with no `*` entry lists nothing.
- A literal `include` belongs on the package that yields it: on the base it is copied onto every
  package and throws in each one that cannot yield it. Write it in `.patch(['<package>'], ...)`.
- Objects belong in one module that every remote's config imports. Remotes that group the same
  library differently publish it differently, and core cannot detect that.
- The version is read again on every build, whether or not a save reached the library, so a version
  saved before its code names the old code until the code is saved too. One the build refuses fails
  it after bundling, so the new file is in the output folder and `remoteEntry.json` is the old one.
- A `package.json` on that walk that does not parse fails the build, also when a save is only half
  written; the next good save recovers. Reading on would publish the workspace's version.

Enforced by: `src/lib/typescript/from-ts-config.spec.ts`,
`src/lib/config/resolve-mappings.spec.ts`, `src/lib/config/check-config.spec.ts`,
`src/lib/config/select-mappings.spec.ts`,
`src/lib/config/mapping-version.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/core/build/assemble-federation-info.spec.ts`, `src/lib/core/build/mapping-bundle-plan.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/config/expand-mappings.spec.ts`, `src/lib/config/discovery/published-mappings.spec.ts`,
`src/lib/core/real-bundler.spec.ts`, `src/lib/core/rebuild-versions.spec.ts`,
`src/lib/core/characterisation.spec.ts` (D14, D17, D34, D35, D44, D45, D59)
Issues: core#198, core#213, core#214, core#215
History: core#206 per-mapping package field (closed) → core#208 `build: 'paths'` (4.9.0-next.1 only)
→ core#214 `.package(prefix, cfg)` → core#215 identity only, no own bundle → 5.0 only a
declaration groups mappings; a declared package publishes one version instead of failing the build
→ 5.0 `build: 'package'` bundles by the mapping package, not the npm-style name → 5.0 every
mapping package has a version, resolved in normalize; `features.mappingVersion` throws → 5.0
`sharedMappings: { packages }` with explicit `entries`, built by `fromTsConfig`; names are package
keys; `.package()` in call order from the base, and it may set `build`; `mappingsFromWorkspace`
throws → 5.0 a package publishes what its `secondaries` list, by the shared rule; `glob` lists
its `*` entries' matches and an exact `include` resolves through its own entry (D35). A `*` key
whose path has no `*` published the literal key → 5.0 it throws (D59). A literal entry was listed
as written, a folder or a missing path → 5.0 by the module it names, as the walk reads it. With
`features.ignoreUnusedDeps: false` every listed entry was published unwalked and a `*` entry
without `glob` published nothing → 5.0 the walk always decides what a mapping package publishes;
`features.ignoreUnusedDeps` throws. A record derived its range at write time, `~` unfloored, and
took a range written as `version` as its version → 5.0 both resolve in normalize, the `~` floored,
and the version must be exact (D17) → 5.0 every mapping package is a bundle of its own;
`mapping-bundle` and `build: 'separate'` removed (D12, D66) → 5.0 `build: 'pool'` and `'all'` build
several mapping packages in one bundle, each with its own record → 5.0 the version is read again on
every build, and an unreadable `package.json` throws instead of being skipped
Related: [Shared packages](shared-packages.md), [Shared mappings](shared-mappings.md),
[Chunks](chunks.md)
