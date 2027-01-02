# Mapping packages

[Docs](../README.md) › Architecture

## Rules

- `sharedMappings` is `{ packages }`: each key a package, each value its config plus `entries`,
  a map of specifier (or a pattern with one `*`) to a path relative to the workspace root with the
  same `*`. A package is what its `entries` list: membership is explicit, the counterpart of
  `exports` for an npm package. `secondaries` says which of them it publishes.
- A package publishes by the rule of a shared package: a reached entry is published, `exclude`
  always wins, an `include` is published unreached, and `prune: false` publishes every listed entry
  once one is reached. It lists its literal entry keys and, with `glob: true`, the matches of its
  `*` entries on disk. Each is read as the module its path names
  ([Shared mappings](shared-mappings.md)). An entry that names none, such as a missing path, a
  declaration or an installed package, is left out; a `glob` over a `*` entry that lists no entry
  point throws. A `glob` lists files, so it does not find a folder by its `package.json`.
- An exact `include` must resolve through an entry of its own package to a module, or the build
  fails, unless an `exclude` matches it. An `include` with a `*` lists nothing; it only matches what
  is listed or reached.
- A literal packages key is one package, with one config and one version, whatever its entries
  are named. A `*` packages key is exhaustive: every specifier one of its entries yields is a
  package of its own, with the key's config.
- One lookup over the entries of every package gives a specifier its entry, by TypeScript's `paths`
  precedence ([Shared mappings](shared-mappings.md)). The entry's package owns the specifier.
- `fromTsConfig(from, base)` writes the object from the tsconfig's `paths` when normalize calls
  its `get`: one package per key, its first target, `base` on each. Its calls
  take package keys, as `fromPackageJson`'s do: a name covers the key equal to it and the keys
  under it at a `/`, and a `*` in a name is literal text. `.only`, `.skip` and `.patch` keep,
  remove or configure keys; `.patch` merges `secondaries` deeply.
- `.package(name, cfg)` moves every entry at or under `name` still in the state into one package
  `name`, in call order. It keeps the settings of the packages it takes in, with `cfg` patched on
  each. When the results differ it throws, so a field they disagree on belongs in `cfg`, or in a
  `.patch` of `name` after the call instead of on the keys. A default that is spelled out is no
  difference, except inside `requiredVersion`.
- An outer `.package` written later takes an inner one in, and throws when the inner one has
  settings the other keys lack. To keep the two apart, write the outer call first: an inner one
  written later carves its entries out, also when it takes all of them. It keeps the settings of the
  outer package, but takes `requiredVersion` and `secondaries` from the base: the outer package's are
  about its own entries. So one of these two that a `.patch` set before the outer call does not
  reach the inner package, or throws at the outer call when only the inner keys have it. Set it in
  the inner `cfg` or in a `.patch` after it; one for a whole scope goes on the base, which reaches
  both.
- A call takes whole packages. A name inside a package (a member, or a name a `*` entry yields)
  throws, naming the ways out: a paths key of its own, the package, or a `.patch` that excludes the
  name. `.package()` groups paths keys; it does not carve a library out of a `*` key, so
  `.package()` of a name only a `*` key yields throws too. A `.only`, `.patch` or `.package` name
  that no paths key yields throws as a typo; `.skip` of such a name is silent, unless it has a `*`.
  `.package` refuses a bare scope (`@org`) and a `*`; a hand-written object may use either as a key.
- Normalize checks the object, written by hand or by the helper, the same way and never against a
  tsconfig: `entries` required and non-empty, at most one `*` per key and per path, a `*` key's path
  with a `*` (else every name it matches would load one file), one entry key in one package only, no
  field a mapping cannot take (`platform`, as a mapping is built for the browser, `packageJson`,
  `entryPoint`, `packageInfo`, `includeSecondaries`), `build` only `'package'`, `'pool'` with a
  `pool` label, or `'all'`. An unknown option on a mapping package throws as on a shared one (see
  [Shared packages](shared-packages.md)).
- Every mapping package publishes under its own name, npm-style or not. Which names fail the build
  is in [Published imports](published-imports.md).
- `build` says which bundle a mapping package is built in (names: see [Chunks](chunks.md)). Each
  package keeps its own record, version and config in any of them.
  - `'package'`, the default, is a bundle of its own, so `@org/ui/kit` and `@org/ui-kit` build apart.
  - `'pool'` builds the mappings of one `pool` label in one bundle, as for shared packages: they
    must agree on `shareScope`, and the runtime treats them as one family. A `pool` label without
    it is published and builds nothing together.
  - `'all'` builds every mapping that sets it in one bundle; set it on the `fromTsConfig` base. A
    `.patch` to `'package'` or `'pool'` keeps a mapping out.
- Packages that hold shared state and depend on each other are coupled explicitly: as one package,
  with `.package()` for keys at or under one package name, else as one hand-written packages key; or
  as a pool, when each keeps its own version and config. Core never infers coupling.
- The normalized `sharedMappings` holds one record per package: the config without `entries` and
  `secondaries`, and `entryPoints` as specifier -> file, the shape of the package's record in
  `remoteEntry.json`. Nothing in it but `entryPoints` is absolute, so output names do not depend
  on the workspace root.
- Every mapping package has a version: `requiredVersion: { version }`, else the first
  `package.json` with a `version` from its source entry's file up to the workspace root. The source
  entry is the one named like the package, else the first listed; a package of several entries
  publishes its version, whatever the other libraries' `package.json` files say. A version that is
  not exact fails the build, and so does a package with none, also with `strictVersion: false`.
  `version` directly on a mapping throws, naming `requiredVersion`.
- Its `requiredVersion` is resolved along with it, as a shared package's is (see
  [Shared packages](shared-packages.md#versions)), with no declared range: `'auto'` takes `~` on
  the version, floored (`1.2.3` gives `~1.2.0`).
- Normalize resolves both only to refuse a config early; the normalized package keeps what the
  config asked for. Each `remoteEntry.json` resolves them again, after its bundles are built.

## Why

- A package is published as one unit (see [Shared packages](shared-packages.md)). For mappings
  only the user knows which libraries form one package, so the object says it.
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
- A record without a version cannot be negotiated by the runtime, so a missing one fails before
  anything is built.

## Rejected

- One flag that keeps every entry of a package unreached (4.x `keepAll`): an `include` names what
  is kept.
- Reading a `*` key's folder whenever its bare name is included: a second listing trigger beside
  `glob`.
- `.package()` applied before every other call, whatever the call order (4.x): a later call could
  not change its config, and a carve-out inherited the outer package's version too.
- A carve-out that starts from the base: a `.patch` of the whole scope no longer reached the inner
  package once an outer `.package()` stood in between.
- Grouping mappings under their npm-style name (`@scope/name`, 4.x): independent libraries such as
  `@org/ui/table` and `@org/ui/button` were published as one package.
- `.package()` that starts from the base and drops the settings of the keys it groups: a `.patch`
  written before it was lost without a word.
- `'all'` on one mapping for every mapping without a `build`: a setting of one package changed how
  the others are built.
- tsconfig `paths` keys as package identity alone, without `.package()`: tools that write one exact
  key per entry point would split one library into packages served from different remotes.
- Failing the build when the libraries of one package read different versions (4.x): the user made
  them one package, so it has one version.

## Limits

- Key order is JS property order (integer-like keys first) when two keys tie, crossing `*` entries
  included.
- `.package(n)` beside a catch-all with no `n/*` key moves only `n`: each `n/<x>` stays its own
  package through the catch-all.
- `.skip(n)` removes only the keys at or under `n`, so a remaining `*` entry that yields `n` still
  makes it a mapping, as does `.only` with a `*` name for the literal keys it drops. Leave it out
  with `.patch(['<* key>'], { secondaries: { exclude: ['<n>', '<n>/*'] } })`, in the cfg of a
  `.package` above that entry, or after it.
- A hand-written literal packages key need not relate to its entries' names.
- Code two mapping packages share by relative import is copied into each package's bundle and runs
  once per copy. Make them one package, or give the shared code a paths key and import it by that name; a
  key alone is not always enough ([Mapping imports](mapping-imports.md#limits)).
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
    with a bundle per package, the default, in a ring too, or through a file of no library that
    several pull in and that imports from them. Make them one package, named after one of its
    entries; every import name stays:

    ```js
    packages: {
      '@org/a': { entries: { '@org/a': 'libs/a/index.ts', '@org/b': 'libs/b/index.ts' } },
    }
    ```

    They then share one version and one config, and every remote must group them the same way.
    A file that needs something a library sets up at load must still import that setup itself.
- A save in one mapping rebuilds the whole bundle it is in, so `'all'` can slow down saves for an
  adapter that does not compile per bundle. `build: 'package'` keeps a heavy library out.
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

Enforced by: `src/lib/config/from-ts-config.spec.ts`,
`src/lib/config/resolve-mappings.spec.ts`, `src/lib/config/check-config.spec.ts`,
`src/lib/config/select-mappings.spec.ts`,
`src/lib/config/mapping-version.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/core/build/assemble-federation-info.spec.ts`, `src/lib/core/build/mapping-bundle-plan.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/config/expand-mappings.spec.ts`, `src/lib/config/discovery/published-mappings.spec.ts`,
`src/lib/core/real-bundler.spec.ts`, `src/lib/core/rebuild-versions.spec.ts`
Issues: core#198, core#213, core#214, core#215
History (4.x → 5.0): `version` on a mapping → `requiredVersion: { version }`. A mapping without a
version, or with `features.mappingVersion: false`, published `version: ''` → every package has a version. A record's `'auto'` range was `~` unfloored → floored. All mappings built in
one bundle unless `build` was set → a bundle per package. `build: 'separate'`, a bundle per entry →
removed. `.package()` was identity only → it may set `build`. A `*` key whose path has no `*`
published the literal key → it throws. A `package.json` that does not parse was skipped with a
warning → it fails the build.
Related: [Shared packages](shared-packages.md), [Shared mappings](shared-mappings.md),
[Chunks](chunks.md)
