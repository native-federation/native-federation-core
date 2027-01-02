# Build adapter

[Docs](../README.md) › Architecture

## Rules

What an adapter must do is in [The contract](../contract.md); the exact rule for a field is on that
field, in `src/lib/domain/core/build-adapter.contract.ts` and `federation-options.contract.ts`. This
page holds how core works with it.

**Who owns what**

- A value that would change if a different adapter built the same app belongs to the adapter. A
  value that would change if the same adapter built a different app belongs in
  `federation.config.mjs`. No knob is settable in both places, and no adapter option overrides a
  config field.
- Core imports no bundler and contains no framework-specific code. It plans the bundles and
  post-processes what comes out: import rewriting, content naming, integrity, `remoteEntry.json`.
- The adapter passes core only the run facts core reads, as one `NFAdapterOptions` object.
  Everything else (logging, its watcher, ports, the tsconfig a bundle compiles with, bundler
  settings and caches) stays in the adapter.
- Changing `dev`, `outputPath`, `cacheRoot` or `buildNotificationsEndpoint` never changes the
  published selection. The other run facts and `NFBuildAdapter.externals` may.
- The config's `externals` name what the host or another micro frontend provides to this app;
  `NFBuildAdapter.externals` name what the adapter adds to every app it builds (a dev client, a
  polyfill). Both are externals in one list (see [Externals](externals.md)).
- When core needs a fact only the bundler knows, the adapter reports it through a contract field.
- Core says what a `require()` of a shared name gives, since that reads back the entry core generates
  for a CommonJS package: `toRequireResultSource` (`./internal`). The adapter wires it into its
  bundler. It is a string in ES5 syntax, so core's own build cannot change code that runs in a
  browser.

**Starting core**

- `await federationBuilder.init({ options, adapter })` resolves to a new builder, whose `config` and
  `options` hold what was normalized and `bareImports` the names the bundler leaves bare (each
  bundle's `NFBundleOptions.bareImports` adjusts it; see the [glossary](../glossary.md)). Each
  builder builds and closes through the adapter its `init` took.
- `analyzer` is what the factory of an analyzer package returns: `typescriptAnalyzer({ tsConfig })`
  of `@softarc/native-federation-typescript-analyzer`. What only the analyzer needs, such as the
  tsconfig the build compiles with, is an option of that factory; core adds what it knows, the
  `workspaceRoot`. Core has no analyzer of its own and does not depend on a compiler.
  An adapter pins both packages to one minor (`~`), a prerelease to its exact version. Core calls it
  at most once per normalize, when a `fromTsConfig(...)` is read or something is shared or mapped, and
  throws naming the field when it is missing. What it resolves to serves the whole builder:
  `fromTsConfig`, the walk, and the mapping imports of every rebuild.
- An analyzer knows the language and the compile's tsconfig, and answers about one file or specifier.
  Core follows files, and decides what is the same for every analyzer: which imports are assets, how
  exports link, letter case (of workspace files), and the script behind a `.d.ts`.
- An analyzer member throws when it cannot answer; `null`, `[]` and an empty map are answers. The
  throw fails the build with that error, also from `resolveMappingImport` inside a bundler hook: let
  it through. The next rebuild builds what the failed one left.
- `close()` releases everything `init` opened, so an adapter calls it after a one-off build too: the
  adapter, then the analyzer if it has a `dispose`, also when the adapter's `dispose` fails. An `init`
  that fails disposes the analyzer itself, since its caller gets no builder to close. When both fail,
  the first error is the one thrown.
- `sharedCacheKey` is required: the adapter states what, besides core's own inputs, changes the
  bytes of a shared bundle (see [Shared cache](shared-cache.md)). `init` checks it at runtime too,
  since a JS adapter bypasses the types, and throws when it is missing or still has its 4.x name
  `externalsCacheKey`.
- Every `entryPoints` file starts the walk, next to the exposed modules; one that does not exist
  throws, naming the option. List the entry of every bundle the adapter builds itself with core's
  `bareImports`: core's bare-import check scans only the files core built, so nothing else notices
  what such a bundle imports.

**Building**

- `fb.build()` is a full build. After a builder's first success, `fb.build({ modifiedFiles })`
  rebuilds what changed, and `modifiedFiles: []` means nothing did: core builds what an earlier run
  left, and little else ([File watcher](file-watcher.md)). An adapter that does not know what changed
  leaves `modifiedFiles` out: core then builds in full, again until a build succeeds, even if the
  next `fb.build` gets a list.
- A full build sets every mapping and exposed bundle up again and calls every `build` without a list.
  It runs the shared bundles too, through their [cache](shared-cache.md); a shared bundle's `build`
  never gets a list.
- On a rebuild, core calls `build` only for a bundle that needs it: one that a change may reach, one
  that an earlier run did not finish, or a shared one that is not in the cache. An adapter that tells a
  page to reload can go by that call, and remembers it until the page was told: a run can fail after a
  bundle was built.
- A rebuild calls `build` without `setup`, except when an exposed module's file moved. A mapped entry
  that moves needs a restart.
- A rebuild's list can name a file nobody edited, even one the bundle does not read now: the answers
  of `resolveMappingImport` for its imports may have changed (see [Mapping imports](mapping-imports.md)).
- Core rebuilds a bundle's context only through `build`: a context the bundler rebuilds on its own
  (its own watch mode) keeps answering from the run it was last built in.
- A cache that several bundles share is the adapter's to keep right, before each `fb.build` and not in
  `build`: that runs per bundle, so emptying the cache there takes from it what the other bundles
  still need, and a full build gets no list there, also when `fb.build` did.
- Pass core's watcher with the files it reported, `fb.build({ modifiedFiles, watcher })`: it tells
  an edit from a create ([File watcher](file-watcher.md)).

**Reading the result**

- Core reads which output file is which from `kind` and `entry` alone, never from a file name.
- Core throws on a result it cannot read: a duplicate `entry`, an `outName` no output names, an
  `entry` no `outName` asks for (a dynamically imported module reported as an entry), an entry or
  chunk that is not a script, a `kind` other than the three, a file reported twice (as one kind or
  two), and a relative path.
- `inputs` is attributed per bundle: a compiler cache that spans every bundle is not one bundle's
  inputs. Core adds the nearest `package.json` above each input itself.

**Testing an adapter**

- An adapter proves the contract with a real build through core, in its own CI: a full `fb.build()`
  and one rebuild, from an empty `cacheRoot` with at least two shared packages, so shared bundles
  build in parallel. The first build throws on every output and bare-import rule; the rebuild only
  warns on bare-import findings, so the spec fails on a warning.
- The same spec checks that a file only a plugin reads is in `fb.inputs`, after the build and after
  a rebuild whose `modifiedFiles` names that file, so the rebuild really builds its bundle.
- After a rebuild whose save flips a deep import (a barrel drops a name another library
  deep-imports), and after a save that skips a bundle, `remoteEntry.json` and every listed file equal
  those of a fresh full build.

## Why

- Native Federation is used with esbuild, the Angular CLI and other bundlers, and with any
  framework. If core bundled code itself, it would have to pick one of each, and every other
  setup would need a fork.
- What a remote publishes must look the same whatever built it, so the post-processing stays in
  core.

## Rejected

- Adapter options that repeat a config field or that core never reads (4.x `projectName`, `verbose`,
  `watch`, `watchLinkedDeps`), or an adapter's own options type extending `NFAdapterOptions`: one
  build has two identities, and core carries options it never uses.
- Guessing per bundler from its conventions (file naming, chunk naming, output layout): they differ,
  and a wrong guess fails silently. Matching entries by file name (4.x) read an exposed `./chunk` as
  the bundler's `chunk-<hash>` file.
- A `'module.exports'` export on the entries core generates, to tell a CommonJS package from an ES
  module: remotes built by 4.x lack it, so the test by name stays, and some browser targets do not
  allow a string as an export name.
- Counting an inherited property as a key in that test: core lists a package's own keys only, so it
  would only take more ES modules for CommonJS.
- The tsconfig the build compiles with as an adapter option of core: core only passed it on, and it
  means nothing to an analyzer that reads no tsconfig.
- An analyzer inside core: every install brings a compiler, and core has to release for each new
  version of that compiler.
- An entry point with a test kit for adapters: most of it re-ran the checks `fb.build()` already runs
  or covered what a real build already catches, and it would be a permanent export.
- A `'sourcemap'` output kind: core pairs a map with its file by the name `<file>.map`, cache hits
  included, and a kind cannot say which file a map belongs to.
- Per-bundle options with compile context and core's state (4.x `tsConfigPath`, `dev`, `mappedPaths`,
  `cache`): the same run facts arrived once per bundle, and every adapter built the mapping resolver
  itself.
- An adapter building the `FederationCache` and passing it to core (4.x): only the folder survived
  normalize, and core never read the bundler cache in it.
- The build steps on `.` next to `federationBuilder` (4.x `buildForFederation`,
  `normalizeFederationOptions` and others): a second way to run a build, and an adapter that took it
  held core's cache. `fb` covers all of them.
- One adapter or one builder per process (4.x `setBuildAdapter`): when builds of two builders
  overlap, one builds its later bundles through the other's adapter.

## Limits

- Each `init` needs its own adapter instance, also when the builds do not overlap. An adapter keys its
  contexts by bundle name, which two builders can share (every exposed bundle has the same one), so a
  rebuild would run the other builder's context, and `close()` disposes all of them.
- Builds of two builders may overlap when each also has its own watcher, its own
  `<cacheRoot>/<name>` folder (see [Shared cache](shared-cache.md)) and its own `outputPath`, and
  `dispose()` stops nothing process-wide, such as a bundler service both use. Core checks none of
  this.
- Builds of one builder must not overlap: they share its cache and its output files. Core does not
  check it; `RebuildQueue` (`./internal`) runs one at a time, and a call superseded while it waits
  resolves as `cancelled` without building.
- A dev server that calls `init` again for the same app shares the cache folder and `outputPath` with
  the old builder. Abort the old builder's running build, wait until it settles and `close()` the old
  builder before the new one builds; otherwise the old build can write its `remoteEntry.json` over
  the newer one. A new `init` does not see an edited `federation.config.mjs`: Node keeps the module it
  loaded, so a config change needs a new process.
- The log level is process state, so it applies to every builder.
- A plain-JS adapter that still reads a 4.x field of the `setup` options (`hash`, `external`) gets
  `undefined`, without an error; only the types catch it.
- Core cannot tell whether `inputs` is complete: a file a plugin reads on the side and leaves out
  is not watched.
- Core checks an adapter only where it reads the output, and a build that passes can still be wrong
  at runtime.
- A bundle the adapter builds itself whose entry is not in `entryPoints`: a package only it imports is
  pruned, so it is inlined, and an entry point nothing else imports of a published package stays bare
  and is published nowhere.

Enforced by: `src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/rebuild-queue.spec.ts`,
`src/lib/core/normalize-options.spec.ts`,
`src/lib/core/build/build-for-federation-chunks.spec.ts`,
`src/lib/core/build/read-bundle-outputs.spec.ts`, `src/lib/core/real-bundler.spec.ts`,
`src/lib/utils/package/cjs-named-exports.spec.ts`
Issues: core#193, core#200, core#203, core#204, core#218, core#219, core#226, core#227
History: `FederationOptions` and one builder per process → 5.0 `NFAdapterOptions` and a new builder
per `init`; `build` returned a list of files → 5.0 `NFBundleResult`; `externalsCacheKey`, optional → 5.0 `sharedCacheKey`, required.
Core read imports and tsconfigs with TypeScript itself → 5.0 the adapter passes an `analyzer`
Related: [Externals](externals.md), [Output files](output-files.md),
[Shared cache](shared-cache.md), [Chunks](chunks.md), [Mapping imports](mapping-imports.md)
