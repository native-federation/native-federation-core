# Public API

[Docs](../README.md) › Architecture

## Rules

- The package exports four entry points: `.` (the build API, `federationBuilder`), `./config` (for
  federation configs), `./domain` (types and contracts) and `./internal`. `./domain` is re-exported
  whole from `.`.
- `./internal` is for adapters, not app configs, and may change between minor versions, never
  stable within a major. A consumer of it pins core to a minor version (`~`).
- The types every entry point emits check on TypeScript 5.0 and newer: configs and adapters are
  written in workspaces that pin an older one than core builds with.
- `./domain` loads no Node built-in or package at runtime, so the runtime can import it.
- Frozen for 5.x: the `remoteEntry.json` records and every export of `.`, `./config` and `./domain`,
  except the derived views `fb.config` and `fb.options` hand out and the shape of an
  analyzer. That covers what the user writes in `federation.config.mjs` (`FederationConfig` and
  every named type its fields take), the adapter contract (`federationBuilder`, what `init` takes
  and returns, every other type that reaches an adapter through them) and the records.
  `importmap.json` is not frozen: it is a standard import map, not a core contract. Nor is the
  content of `nf-graph.json` (`ImportGraph`): a minor may add fields and kinds of `build`, and a
  change that breaks a reader gets another key than `files` or `bundles`. The `importGraph` field
  that names the file is frozen.
- Core's derived views are not frozen: the declared config, the normalized config and the
  normalized options. `fb.config` and `fb.options` hand out the last two, and `./internal` exports
  only the type an adapter names, `NormalizedFederationConfig`.
- The analyzer contract is not frozen: what an `analyzer` takes, implements and returns. Its types are
  on `./internal`. A patch never changes it, a minor may. Passing on what the factory of an analyzer
  package returns stays stable.
- When the promise of an analyzer member changes, the member gets a new name. Core and an analyzer of
  another version then fail on the missing member, instead of misreading each other's answers.
- A stable signature reaches an unfrozen type only at `fb.config`, `fb.options`, `build`'s
  `watcher` (`NfFileWatcher`), `withNativeFederation`'s result, and the `analyzer` of
  `NFAdapterOptions`. Code that reads into one pins core to a minor version (`~`). Adding such a
  place is a review decision.
- A declared config from an older 5.x core still normalizes: its `$version` stays for all of 5.x,
  and a field a minor adds is optional on the declared config and defaulted in normalize.
- An unknown option in the config throws (see [Shared packages](shared-packages.md)), so a config that
  sets one a minor added fails on an older 5.x core.
- A frozen contract changes in a 5.x minor by direction:
  - what core hands an adapter in-process (`NFBundleOptions`, `OutputFile`,
    `FederationBuilder` …) or a config (`PackageJsonDependenciesBuilder`, `TsConfigMappingsBuilder`)
    may gain any field; code that builds or stubs one itself may have to add it;
  - a `remoteEntry.json` record (`FederationInfo` and what it holds) gains only optional fields;
  - what the user or an adapter writes (`*Config`, `ConfigBuilder`, `NFAdapterOptions`,
    `BuildHelperParams` and `build()`'s options, `NFBuildAdapter` and what it returns) gains only
    optional fields;
  - no union a reader switches on (`NFBundleKind`, `platform`) gains a value.
- On `.`, `./config` and `./domain`, a name's suffix (or `NF` prefix) says what it is. The rule
  binds every name added after 5.0.0; the 5.0.0 snapshot keeps the older ones as they are.
  - `*Config`: a value written in `federation.config.mjs`;
  - `*Options`: what code passes at run time;
  - `*Info`: a `remoteEntry.json` record;
  - `*Builder`: an object whose methods build or configure (the `./config` helpers' results,
    `FederationBuilder`);
  - `NF*`: a type of the build-adapter contract.
- Every named object type a config field takes is public, through `./config` (so `./domain` and `.`
  too). `features` stays an inline object.
- Something is exported only when it has a known consumer, or a contract tells adapters to use it.
  Review enforces this, not the snapshot.
- Every export of every entry point is snapshotted. Adding, removing or renaming an export means
  updating the snapshot on purpose. Deprecations show in the snapshot; the chunk fields and the
  `$version` of `remoteEntry.json` are pinned by type as well.
- On `.`, `./config` and `./domain`, removals go through a deprecation and land in a major version.
- No name 5.0 renamed keeps an alias: an old name fails to compile. The adapter's cache key, which a
  JS adapter bypasses the types for, fails loudly: `federationBuilder.init` rejects an adapter that
  sets `externalsCacheKey` instead of `sharedCacheKey`.
- A removed config helper a config calls (`shareAll()`, `share()`, `fromPackageJson().filter()`,
  `mappingsFromWorkspace()`) stays as a stub that throws, naming what replaces it and its anchor in
  the v5 migration guide. Any other removed export (`DEFAULT_SKIP_LIST`, `setInferVersion()`,
  `findRootTsConfigJson()`, `inferProjectPath()`) fails at link time; the release note names it.
- A changed `./internal` signature fails only to compile; a JS caller's dropped argument is ignored,
  so the release note names it too.
- The freeze and the direction rule bind from 5.0.0; prereleases may still break them.

## Why

- Adapters, app configs and the runtime import from core, each for a different purpose and with
  different stability needs.
- A config, an adapter and a remote built by another core version meet core at the three frozen
  parts. The derived views are core's working state: freezing them would freeze normalize.
- When exports grow without anyone deciding to add them, every helper becomes something someone
  may depend on, and a later cleanup turns into a breaking change. The snapshot makes every
  surface change a reviewed diff.
- A new required field breaks everything that writes the type, while a new field core hands out
  breaks only code that builds the object itself. A new union value breaks every reader that
  switches on it.
- The analyzer contract has one implementation, `@softarc/native-federation-typescript-analyzer`. A
  second one, such as an oxc-based one for TypeScript 7, may need it to change.
- A record is read across versions: the orchestrator reads remotes built by every 5.x core. An
  adapter that reads a new field raises its own core floor; a record's reader cannot raise the
  floor of the remotes it loads.

## Rejected

- A `./internal/browser` entry, the browser-safe part of `./internal`: the orchestrator imported
  it for two helpers 5.0 removed, so no consumer was left. `./domain` is the browser-safe entry.
- The derived views on `./domain`, or all of them promoted to the frozen entries: they change
  whenever normalize does, and adapters read only two of them.

## Limits

- The type pins are stricter than the direction rule: a new optional member fails them too.
  Editing a pin is the review signal.
- `fb.options` leaves out the cache by a shallow copy. It hides the cache; it does not stop a
  caller from changing what core reads.

Enforced by: `src/public-api.spec.ts`, `.github/workflows/verify.yml`,
`src/lib/config/from-package-json.spec.ts`, `src/lib/core/federation-builder-init.spec.ts`
Issues: core#157, core#163, core#226
History: 4.x also had `./internal/browser` → 5.0 `./domain` is the browser-safe one. 4.x
exported the build steps from `./internal` → 5.0 only `federationBuilder` runs them. 4.x exported
`BuildNotificationOptions`, `MappingConfigInput`, `SharedMappingEntry` and
`NormalizedFederationOptions` from `./domain`, not marked deprecated → 5.0 has none of them there.
4.x named `NFAdapterOptions` `FederationOptions`, `NFBundleOptions` `NFBuildAdapterOptions`,
`NFBundleOutput` `NFBuildAdapterResult`, and had `DenseSharedInfo` beside a flat `SharedInfo` → 5.0
has only the new names, and `SharedInfo` is the dense record.
`linkedSharedDirs` took `fedOptions` too → 5.0 takes only the config
Related: [Build adapter](build-adapter.md)
