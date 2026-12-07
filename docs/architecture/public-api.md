# Public API

[Docs](../README.md) › Architecture

## Rules

- The package exports six entry points: `.` (the build API), `./config` (for federation
  configs), `./domain` (types and contracts), `./internal`, `./internal/browser` and
  `./typescript` (the providers an adapter passes as `navigator` and `analysis`).
- `./typescript` is opt-in: it is the only entry point that loads TypeScript, and only when an
  adapter calls one of its factories (see [TypeScript dependency](typescript-dependency.md)).
- `./internal` and `./internal/browser` are for adapters and the runtime, not app configs, and may
  change between minor versions, never stable within a major. A consumer of either pins core to a
  minor version (`~`).
- `./internal/browser` is the browser-safe part of `./internal`. It and `./domain` load no Node
  built-in or package at runtime, so the runtime can import them.
- Something is exported only when it has a known consumer, or a contract tells adapters to use it.
  Review enforces this, not the snapshot.
- Every export of every entry point is snapshotted. Adding, removing or renaming an export means
  updating the snapshot on purpose.
- On `.`, `./config` and `./domain`, removals go through a deprecation and land in a major
  version. A type that appears in a stable signature is stable, whatever entry point exports it.
- No name the 5.0 dependency vocabulary renamed (`external` → dependency, bare import, shared)
  keeps an alias: an old name fails to compile. The adapter's cache key, which a JS adapter
  bypasses the types for, fails loudly at registration: `setBuildAdapter` rejects an adapter that
  sets `externalsCacheKey` instead of `sharedCacheKey`.
- A removed config helper a config calls (`shareAll()`, `share()`, `fromPackageJson().filter()`)
  stays as a stub that throws, naming what replaces it and its anchor in the v5 migration guide. A
  removed export nothing calls at config time (`inferProjectPath`) fails at link time instead; the
  release note names it.
- A changed `./internal` signature fails only to compile; a JS caller's dropped argument is ignored,
  so the release note names it too: `linkedSharedDirs(config)` no longer takes `fedOptions`.
- Provider contracts are split by direction, and the rule binds from 5.0.0; prereleases may still
  break them. From 5.0.0, what a provider implements or returns (`ModuleNavigator`, `ModuleAnalysis`,
  `AnalysisSession`, `ImportEdge`, `AliasMap`, `BindingId`) is frozen within the major: no new
  required member, no new `kind` value, no changed parameter type. What core hands in
  (`ProviderContext`, `ResolveScope`, `Resolve`, the `exports` options) may gain fields in a minor,
  each optional and safe for a provider to ignore.

## Why

- Adapters, app configs and the runtime import from core, each for a different purpose and with
  different stability needs.
- When exports grow without anyone deciding to add them, every helper becomes something someone
  may depend on, and a later cleanup turns into a breaking change. The snapshot makes every
  surface change a reviewed diff.
- Providers are written against the published types: a new required method or `kind` value breaks
  every one of them, while a new field core passes in breaks only code that builds the object itself.

## Limits

- `ShareExternalsOptions`, `ShareAllExternalsOptions`, `ResolvedExternalConfig`,
  `ResolvedSharedExternalsConfig`, `ExternalConfigInput` and the `externals` parameter of
  `skip(externals)` and `override(externals)` keep their old names until sharing/04 removes or
  rewrites them.
- The orchestrator still imports `./internal/browser` under a `^4.8.0` range rather than `~`. The
  two helpers it takes there, `densifyExternals` and `toDenseSharedInfoFormat`, are gone from 5.0,
  where every record is dense.

Enforced by: `src/public-api.spec.ts`, `src/entry-points.spec.ts`,
`src/lib/config/from-package-json.spec.ts`
Issues: core#157, core#163, core#226
Related: [Build adapter](build-adapter.md), [TypeScript dependency](typescript-dependency.md)
