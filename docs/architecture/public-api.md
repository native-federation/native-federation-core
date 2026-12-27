# Public API

[Docs](../README.md) › Architecture

## Rules

- The package exports five entry points: `.` (the build API, `federationBuilder`), `./config` (for
  federation configs), `./domain` (types and contracts), `./internal` and `./typescript` (the
  providers an adapter passes as `navigator` and `analysis`). `./domain` is re-exported whole from
  `.`.
- `./typescript` is opt-in: its factories load TypeScript once an adapter calls them. The only
  other export that loads it is `./config`'s `fromTsConfig`, in the `get()` normalize awaits;
  importing an entry point loads none (see [TypeScript dependency](typescript-dependency.md)).
- `./internal` is for adapters, not app configs, and may change between minor versions, never
  stable within a major. A consumer of it pins core to a minor version (`~`).
- `./domain` loads no Node built-in or package at runtime, so the runtime can import it.
- Frozen for 5.x: the `remoteEntry.json` records and every export of `.`, `./config`, `./domain` and
  `./typescript`, except the derived views `fb.config` and `fb.options` hand out and the shape of a
  provider. That covers what the user writes in `federation.config.mjs` (`FederationConfig` and
  every named type its fields take), the adapter contract (`federationBuilder`, what `init` takes
  and returns, every other type that reaches an adapter through them) and the records.
  `importmap.json` is not frozen: it is a standard import map, not a core contract. Nor is the
  content of `nf-graph.json` (`GraphFile`, `FileImports`): it is debug output, and may change in a
  minor. The `importGraph` field that names the file is frozen.
- Core's derived views are not frozen: the declared config, the normalized config and the
  normalized options. `fb.config` and `fb.options` hand out the last two, and `./internal` exports
  only the two adapters use, `NormalizedFederationConfig` and `DeclaredFederationConfig`.
- The provider contract is not frozen: what a `navigator` or `analysis` takes, implements and
  returns. Its types are on `./internal`. Passing `typescriptNavigator` and `typescriptAnalysis`
  uncalled stays stable.
- A stable signature reaches an unfrozen type only at `fb.config`, `fb.options`, `build`'s
  `watcher` (`NfFileWatcher`), `withNativeFederation`'s result, the `navigator` and `analysis` of
  `NFAdapterOptions`, and the providers of `./typescript`. Code that reads into one pins core
  to a minor version (`~`). Adding such a place is a review decision.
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
  updating the snapshot on purpose. Deprecations show in the snapshot; the chunk fields of
  `remoteEntry.json` and the deprecated aliases are pinned by type as well.
- On `.`, `./config`, `./domain` and `./typescript`, removals go through a deprecation and land in
  a major version.
- No name the 5.0 dependency vocabulary renamed (`external` → dependency, bare import, shared)
  keeps an alias: an old name fails to compile. The adapter's cache key, which a JS adapter
  bypasses the types for, fails loudly: `federationBuilder.init` rejects an adapter that sets
  `externalsCacheKey` instead of `sharedCacheKey`.
- A removed config helper a config calls (`shareAll()`, `share()`, `fromPackageJson().filter()`,
  `mappingsFromWorkspace()`)
  stays as a stub that throws, naming what replaces it and its anchor in the v5 migration guide. A
  removed export that is not such a call (`inferProjectPath`, the constant `DEFAULT_SKIP_LIST`)
  fails at link time instead; the release note names it. So do two calls that have no stub,
  `setInferVersion()` and `findRootTsConfigJson()`.
- A changed `./internal` signature fails only to compile; a JS caller's dropped argument is ignored,
  so the release note names it too: `linkedSharedDirs(config)` no longer takes `fedOptions`.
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
- The provider contract has one implementation, core's own. A second one, such as an oxc-based one
  for TypeScript 7, may need it to change.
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

Enforced by: `src/public-api.spec.ts`, `src/entry-points.spec.ts`,
`src/lib/config/from-package-json.spec.ts`, `src/lib/core/federation-builder.spec.ts`
Issues: core#157, core#163, core#226
History: six entry points, `./internal/browser` for the runtime, the build steps and the normalized
options on `.` → 5.0 five entry points: `.` is `federationBuilder` and `./domain`, the derived views
and provider types on `./internal`, the config, adapter contract and records frozen for 5.x. At 5.0.0,
`BuildNotificationOptions`, `MappingConfigInput` and `SharedMappingEntry` were removed, and
`NormalizedFederationOptions` left `./domain`, without a 4.x tag; each has a plain replacement, and
the release note names it
Related: [Build adapter](build-adapter.md), [TypeScript dependency](typescript-dependency.md)
