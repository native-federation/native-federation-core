# Build adapter

[Docs](../README.md) › Architecture

## Rules

- A value that would change if a different adapter built the same app belongs to the adapter. A
  value that would change if the same adapter built a different app belongs in
  `federation.config.mjs`. No knob is settable in both places, and no adapter option overrides a
  config field.
- The adapter passes core only the run facts core reads, as one `NFAdapterOptions` object:
  `workspaceRoot`, `outputPath`, `federationConfig`, `tsConfig`, `entryPoints`, `dev`, `cacheRoot`
  and `buildNotificationsEndpoint`. Everything else the adapter knows (logging, its watcher,
  linked-dep watching, ports, bundler settings) stays in the adapter. An adapter's own options type
  holds an `NFAdapterOptions` and never extends it, so a new core field is a deliberate adapter
  change.
- Changing `dev`, `outputPath`, `cacheRoot` or `buildNotificationsEndpoint` never changes the
  published selection. The other run facts and `NFBuildAdapter.externals` may.
- The config's `externals` name what the host or another micro frontend provides to this app;
  `NFBuildAdapter.externals` name what the adapter adds to every app it builds (a dev client, a
  polyfill). Both are externals in one list (see [Externals](externals.md)).
- `const fb = await federationBuilder.init({ options, adapter })` is the way to start core; `init`
  adds the adapter's `externals` to the config's externals and resolves to a new builder, whose
  `config` and `options` hold what was normalized and `bareImports` the names the bundler leaves
  bare (each bundle's `NFBundleOptions.bareImports` adjusts it; see the
  [glossary](../glossary.md)). A builder's first build is a full build; `fb.build()` rebuilds
  what changed after that. Each builder builds and closes through the adapter its `init` took.
- Core plans the bundles (what is shared, mapped and exposed) and post-processes what comes out:
  import rewriting, content naming, integrity, `remoteEntry.json`. An `NFBuildAdapter` does the
  bundling.
- `setup` receives what one bundle needs, `NFBundleOptions`: its `kind`, copies of its entry
  points (`fileName`, the file on disk with its symlinks kept, and `outName`, sorted by
  `outName`), `bareImports`, the mapping resolver, `outdir`, `chunks` (always `true` for the exposed bundle) and `platform` (on shared bundles
  only: the config's). Bundle names are opaque: `<segment>-<hash>`, unique across shared and
  mapping bundles (see [Chunks](chunks.md)). Compile context (the tsconfig, dev mode) and the
  bundler's own caches belong to the adapter, which takes them when it is created.
- A second `setup` for a name replaces the first; a rebuild calls it when an exposed module's file moved. A mapped entry that moves needs a restart.
- The adapter passes the providers in `NFAdapterOptions`: `navigator` and `analysis`, the factories
  `./typescript` exports. Core calls each at most once per normalize, only when the build needs it
  (the navigator when something is shared or mapped, for the walk; the analysis when a mapping
  is published), and throws naming the field when it is missing.
- Core builds the mapping import resolver and passes it as `resolveMappingImport`; the adapter
  only calls it from its resolve hook (see [Mapping imports](mapping-imports.md)). Core rebuilds a
  bundle's context only through `build`: a context the bundler rebuilds on its own (its own watch
  mode) keeps answering from the run it was last built in.
- Use the resolver a bundle's `setup` received for that bundle only, and call it for the relative
  imports of every file of that bundle in `modifiedFiles`: core records each bundle's answers to
  decide what a later save rebuilds ([File watcher](file-watcher.md)).
- A rebuild passes each mapping and exposed bundle's `build` its `modifiedFiles`: every file changed
  since that bundle's last successful build. A bundle a failed run never reached still gets the
  files that run saw, on top of the next run's. An empty list means unknown: the bundler trusts no
  cache. A rebuild handed an empty `modifiedFiles` means the same to core: it rebuilds every
  island.
- Pass core's watcher with the files it reported, `fb.build({ modifiedFiles, watcher })`, so core
  can tell an edit from a create. Without it, every changed file no bundle read counts as created
  and rebuilds the islands near it.
- Seed or check: every bundle an adapter builds with core's `bareImports` is either a starting file
  of the walk (`entryPoints`) or hands its output files to core's bare-import check, because the
  check scans only the files core built, and a declared package that only such a bundle imports
  would stay bare and be published nowhere. Core takes no such files yet, so starting files are the
  means; the input lands when an adapter asks. A bundle built without core's `bareImports` is
  outside the rule. Every `entryPoints` file starts the walk, next to the exposed modules; one that
  does not exist throws, naming the option.
- `sharedCacheKey` is required: the adapter states what, besides core's own inputs, changes the
  bytes of a shared bundle (see [Shared cache](shared-cache.md)). `NFBuildAdapter` is an interface
  an adapter type can extend. `federationBuilder.init` checks the key at runtime too, since a JS
  adapter bypasses the types, and throws when it is missing; when the adapter still sets the old
  name `externalsCacheKey`, the message names the rename, because such an adapter would also read
  the removed `NFBundleOptions.external` and inline every shared package.
- Core owns its cache. The adapter passes the folder as `cacheRoot` and never a cache object; core
  keeps its files under `<cacheRoot>/<name>` and may empty that folder. An adapter keeps its own
  compiler caches in a folder it names outside it (see [Shared cache](shared-cache.md)).
- Core imports no bundler and contains no framework-specific code.
- Adapter output follows a contract core can check: ES modules, written flat into the one output
  directory core hands it, with every written file reported back. The exact rules live in
  `build-adapter.contract.ts`, next to the fields they apply to.
- `build` returns an `NFBundleResult`: `outputs`, each with its absolute `fileName` and its
  `kind`, and `inputs`. An `'entry'` output names the `EntryPoint.outName` it was built from in
  `entry`. A `'chunk'` is a script the entries reach by import, a module only imported dynamically
  included; anything else is an `'asset'`: a source map, a web worker and its own split files.
  Core reads which file is which from `kind` and `entry` alone, never from a file name.
- Core throws on a result it cannot read: a duplicate `entry`, an `outName` no output names, an
  `entry` no `outName` asks for (a dynamically imported module reported as an entry), an entry or
  chunk that is not a script, a `kind` other than the three, a file reported twice (as one kind or
  two), and a relative path.
- `inputs` lists, as absolute paths, every file whose change can change the bundle's output: the
  modules the bundler resolved and the files its plugins read themselves. It is reported on every
  build, may be empty, and is attributed per bundle: a compiler cache that spans every bundle is
  not one bundle's inputs. `inputs` include every config file the bundle's build read, the
  tsconfig's `extends` chain included. Core adds the nearest `package.json` above each input
  itself.
- When core needs a fact only the bundler knows, the adapter reports it through a contract field;
  core does not guess per bundler.
- An adapter proves the contract with a real build through core, in its own CI: a full
  `fb.build()` and one rebuild (`fb.build({ modifiedFiles })`), from an empty `cacheRoot` with at
  least two shared packages, so shared bundles build in parallel. The full build throws on every
  output and bare-import rule; the rebuild only warns on findings, so the spec fails on a warning.
  The same spec checks that a file only a plugin reads is in `fb.inputs`, after the build and after
  the rebuild, whose `modifiedFiles` names that file, so the rebuild really builds its bundle. After
  a rebuild whose save flips a deep import (a barrel drops a name another library deep-imports),
  and after a save that skips a bundle, `remoteEntry.json` and every listed file equal those of a
  fresh full build. Core exports no conformance kit.

## Why

- Native Federation is used with esbuild, the Angular CLI and other bundlers, and with any
  framework. If core bundled code itself, it would have to pick one of each, and every other
  setup would need a fork.
- What a remote publishes must look the same whatever built it, so the post-processing stays in
  core.

## Rejected

- The run input split over `FederationOptions`, a positional cache argument and `NFAdapterInput`,
  with fields that duplicated the config (`projectName` overriding `name`) or that only the
  adapter read (`verbose`, `watch`, `watchLinkedDeps`): one build had two identities, and core
  carried options it never used.
- An adapter extending `NFAdapterOptions` with its own fields: core would only hand them back, and
  every new core field would leak into the adapter's own schema.
- Guessing per bundler from its conventions (file naming, chunk naming, output layout): they
  differ, and a wrong guess fails silently. A contract field states the answer instead. Matching
  entries by file name (`<name>-<hash>`) and taking every non-entry script for a chunk went with
  it: an exposed `./chunk` was read as the bundler's `chunk-<hash>` file, and a worker was renamed
  as a chunk.
- A `./testing` entry point (`checkBuildOutput`, `runAdapterLifecycle`,
  `checkResolutionAgreement`): the first re-ran the checks `fb.build()` already runs, the second
  covered cases a real build already catches or none can observe (`dispose()`), and the third was
  already a spec of the TypeScript navigator. Each would be a permanent export no consumer needs
  yet; deferred to a 5.x minor, once an adapter asks for a check a real build cannot give.
- A `'sourcemap'` output kind: core pairs a map with its file by the name `<file>.map`, cache hits
  included, and a kind cannot say which file a map belongs to.
- Per-bundle options carrying compile context and core's state (`NFBuildAdapterOptions` with
  `tsConfigPath`, `dev`, `mappedPaths`, `cache`, `isMappingOrExposed`, `optimizedMappings`): the
  same run facts arrived once per bundle, two fields were dead, and every adapter built the mapping
  resolver from `mappedPaths` itself.
- An adapter building the `FederationCache` and passing it to core, its bundler cache inside: a
  supplied cache bought nothing, because normalize copied it and the first build after `init` is
  full, so only the folder and the bundler cache survived the round trip. Core never read the
  bundler cache. A builder typed by that cache (`FederationBuilder<T>`) went with it.
- The build steps on `.` next to `federationBuilder`: `buildForFederation`,
  `rebuildForFederation`, `bundleExposedAndMappings` and `writeFederationInfo` (all `fb.build()`),
  `normalizeFederationOptions` (`init`, read through `fb.config` and `fb.options`),
  `setBuildAdapter` (the `adapter` `init` takes) and `getBareImports` (`fb.bareImports`). They were
  a second way to run a build, and an adapter that took it held core's cache. A singleton
  `federationBuilder` went with them: its views were `undefined` before `init`, and a later `init`
  changed the builder an older caller held.
- The adapter in a module-level registry that each build set and every bundle read: when builds of
  two builders overlapped, one built its later bundles through the other's adapter.
- Handing `setup` core's own entry objects, in config order: they carried `key` and `element` at
  runtime, core changed their `outName` after the build, and config key order moved chunk names
  (see [Chunks](chunks.md)).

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
- That an adapter's options type holds rather than extends `NFAdapterOptions` is guidance; nothing
  enforces it.
- Core checks the adapter's obligations only where it reads the output, not at compile time.
- A plain-JS adapter that still reads a removed `NFBundleOptions` field (`hash` among them) gets
  `undefined`; only the types catch it. One that still reads `external` would inline every
  shared package without an error; `federationBuilder.init` stops it only because such an adapter
  also sets `externalsCacheKey` instead of `sharedCacheKey`.
- Core cannot tell whether `inputs` is complete: a file a plugin reads on the side and leaves out
  is not watched.
- Core's checks are necessary, not sufficient: a build that passes them can still be wrong at
  runtime.
- Until core takes an adapter's checked outputs, a bundle the adapter builds after `fb.build()`
  with core's `bareImports` is covered only when its entry is a starting file; a package only such a
  bundle imports is pruned and inlined instead.

Enforced by: `src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`, `src/lib/core/federation-builder.spec.ts`,
`src/lib/core/federation-builder-init.spec.ts`, `src/lib/core/rebuild-queue.spec.ts`,
`src/lib/core/normalize-options.spec.ts`,
`src/lib/core/build/build-for-federation-chunks.spec.ts`,
`src/lib/core/build/read-bundle-outputs.spec.ts`, `src/lib/core/real-bundler.spec.ts`
Issues: core#193, core#200, core#203, core#204, core#218, core#219, core#226, core#227
History: `FederationOptions`, a positional cache and `NFAdapterInput`, `init` resolving to nothing
→ 5.0 one `NFAdapterOptions` object, `init` resolving to the builder → 5.0 `NFBundleOptions`,
`cacheRoot` instead of a cache object, core passes the mapping resolver → 5.0 `build` returns
`NFBundleResult`, each output's `kind` and `entry`, and `inputs` → 5.0 `hash` removed; core
names chunks and production entries → 5.0 the `packageJson` run option removed: a config
passes `projectPath` to `fromPackageJson()`, else the workspace root's `package.json` is read
→ 5.0 a config names the `package.json` files in `fromPackageJson(from)`, relative to the
workspace root, and normalize calls its `get({ workspaceRoot })` → 5.0 `platform` is the
config's on every shared bundle, bundle names carry no kind or platform word, and the exposed
bundle always splits (follow-ups/09) → 5.0 no conformance kit, deferred to 5.x: a real build
through core is the check → 5.0 `.` exports `federationBuilder` alone, and each `init` resolves to
a new builder that builds and closes through its own adapter → 5.0 the adapter travels with the
build instead of in a module registry
Related: [Externals](externals.md), [Output files](output-files.md),
[Shared cache](shared-cache.md), [Chunks](chunks.md), [Mapping imports](mapping-imports.md)
