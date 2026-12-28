# Native Federation Core - AI Assistant Guide

## Project Overview

**Native Federation** is the Module Federation mental model for micro frontends, built on **ES
modules** and **import maps**. This package is its build side: framework-agnostic and
build-tool-agnostic, it reads `federation.config.mjs`, bundles shared dependencies and exposed
modules through a build-tool adapter, and writes `remoteEntry.json`. A runtime,
[the orchestrator](https://github.com/native-federation/orchestrator), loads that file into a page.
The [Glossary](docs/glossary.md) defines the terms (external, dependency, the walk, published).

- One package, `@softarc/native-federation`, published from the repository root (`files: ["dist"]`),
  managed with pnpm. TypeScript, ES modules only. Runs on Node 22 and newer (`engines.node`).
- `typescript` is a runtime dependency ranged `>=5.0.0 <7`, imported only in `src/lib/typescript`
  ([TypeScript dependency](docs/architecture/typescript-dependency.md)).
- Core imports no bundler and holds no framework-specific code; that belongs in an adapter.

### Commands

- `pnpm build`: esbuild transpiles every `src/**/*.ts` one to one into `dist` (`esbuild.config.mjs`,
  no bundling), then `tsc -p tsconfig.build.json` emits the `.d.ts` files beside them.
- `pnpm typecheck`: the source, then the specs and `__test-helpers__`, which vitest never typechecks.
- `pnpm lint`: ESLint over `src`.
- `pnpm knip`: unused files, exports and dependencies; CI runs it too.
- `pnpm test`: Vitest, once (no watch).

### Package exports

- `.` - The build API: `federationBuilder`, plus everything `./domain` exports
- `./config` - For federation configs: `withNativeFederation`, `fromPackageJson`, `fromTsConfig`,
  `versionFromPackageJson`, plus the config types
- `./domain` - Types and contracts (browser-safe)
- `./internal` - Adapter-facing helpers and types; not for app configs, may change between minors
- `./typescript` - The TypeScript providers adapters pass as `navigator` and `analysis`

What is frozen for 5.x and how names are chosen: [Public API](docs/architecture/public-api.md).

### Where things are

- `src/lib/core/federation-builder.ts` - The main API: `init()`, `build()`, `close()`
- `src/lib/core/normalize-options.ts` - Loads the config, reads its builders, runs the walk
- `src/lib/core/build/` - `build-for-federation.ts` (full build) and `rebuild-for-federation.ts`
  (watch mode); `bundle-shared.ts` and `bundle-exposed-and-mappings.ts` run the bundles;
  `finalize-federation-build.ts` assembles, checks and writes the output
- `src/lib/core/cache/` - The shared cache (on disk) and the federation cache (in memory)
- `src/lib/core/output/` - `remoteEntry.json`, `importmap.json`, `nf-graph.json` and the output checks
- `src/lib/config/` - `withNativeFederation`, `fromPackageJson`, `fromTsConfig`, and how `shared`
  and `sharedMappings` are read and checked; `check-config.ts` throws on unknown options
- `src/lib/config/discovery/` - The walk, and what it publishes
- `src/lib/typescript/` - The providers behind `./typescript`
- `src/lib/utils/package/` - Resolves a shared entry point to the file it bundles
- `src/lib/domain/` - The public types, in `*.contract.ts`; `core/build-adapter.contract.ts` is the
  adapter contract

## Architecture

Writing a remote or an adapter, or changing what `remoteEntry.json` means: open
[The contract](docs/contract.md) first.

Each page in `docs/architecture/` describes how one part of core works today. **Open the page before
changing what it covers**, its Rejected part included. How to keep the pages up to date is in
[docs/README.md](docs/README.md), whose table this one mirrors.

| Page                                                                | Open when                                                                                |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **1. Configuration**                                                |                                                                                          |
| [Workspace root](docs/architecture/workspace-root.md)               | resolving any path or loading a config                                                   |
| [Shared packages](docs/architecture/shared-packages.md)             | changing what is shared, at which version, or what is pruned                             |
| [Package resolution](docs/architecture/package-resolution.md)       | changing which file or install a package entry point resolves to, or reading `exports`   |
| [Shared mappings](docs/architecture/shared-mappings.md)             | changing how `sharedMappings` are read, selected or pruned                               |
| [Mapping packages](docs/architecture/mapping-packages.md)           | changing how mappings group into packages, or `.package()`                               |
| [Mapping imports](docs/architecture/mapping-imports.md)             | a mapped library is evaluated twice, or before proposing a fix for deep imports          |
| **2. Bundling**                                                     |                                                                                          |
| [Build adapter](docs/architecture/build-adapter.md)                 | writing or changing an adapter, or what core expects of its output                       |
| [Externals](docs/architecture/externals.md)                         | touching `externals` or anything that asks "is this external?"                           |
| [Chunks](docs/architecture/chunks.md)                               | changing which bundle code lands in, code splitting, or chunk names                      |
| **3. Output**                                                       |                                                                                          |
| [Output files](docs/architecture/output-files.md)                   | reading, hashing, listing or post-processing built files, or `nf-graph.json`             |
| [Published imports](docs/architecture/published-imports.md)         | an unresolved-import message, `strictImports` or the barrel rule is involved             |
| **4. Across builds**                                                |                                                                                          |
| [Shared cache](docs/architecture/shared-cache.md)                   | changing the shared cache key, layout or invalidation, or what a failed shared run keeps |
| [File watcher](docs/architecture/file-watcher.md)                   | watch mode misses saves or never settles, or touching the watcher                        |
| **5. Packaging**                                                    |                                                                                          |
| [Public API](docs/architecture/public-api.md)                       | adding, removing or renaming an export                                                   |
| [TypeScript dependency](docs/architecture/typescript-dependency.md) | changing the `typescript` range or using a newer TypeScript API                          |

## Configuration

```javascript
import {
  withNativeFederation,
  fromPackageJson,
  fromTsConfig,
  versionFromPackageJson,
} from '@softarc/native-federation/config';

export default withNativeFederation({
  name: 'mfe1', // Application name

  version: versionFromPackageJson(), // Written to remoteEntry.json; or a string such as '1.2.3'

  exposes: {
    // Modules to expose (remotes only)
    './Component': './src/Component.ts',
  },

  // Share the dependencies of package.json (relative to the workspace root) but some-lib, each
  // in a bundle that code-splits (chunks, default true); read when the build starts
  shared: fromPackageJson('package.json', { singleton: true, chunks: true }).skip(['some-lib']),

  platform: 'browser', // What every shared package resolves and builds for (default: 'browser')

  externals: ['host-sdk'], // Left as a bare import but never published; something else provides it

  // One mapping package per tsconfig paths key, but @my-org/ui's entries as one package; read when
  // the build starts (omit to share no mapping)
  sharedMappings: fromTsConfig('tsconfig.json').package('@my-org/ui'),

  // What chunk file names start with, and whether code imports chunks relatively (defaults)
  chunkFiles: { prefix: 'chunk-', relative: true },

  features: {
    strictImports: true, // Default: a build fails on a bare import remoteEntry.json does not declare; after the first success it warns
    importGraph: true, // Default: writes nf-graph.json, who imports what, for devtools
  },
});
```

What each field means and defaults to is in the JSDoc of `src/lib/domain/config/`. What is easy to
get wrong:

- An unknown option throws. A new option goes in its type and in the table of `check-config.ts`, or
  the typecheck fails.
- Most 4.x forms throw, naming their replacement: `shareAll()`, `share()`, `mappingsFromWorkspace()`,
  `.filter()`, `fromPackageJson(cfg)` without a file, a `sharedMappings` array, a top-level `skip`
  or `chunks`, `version: 'auto'`, `features.ignoreUnusedDeps` and `features.mappingVersion`, and on
  a shared package `version`, `platform`, `packageInfo` and `includeSecondaries`.
- The builders read no file while the config evaluates: normalize calls their `get` when the build
  starts. Never call `.get()` in a config.
- Builder calls apply in the order written. A name is a package key that covers the keys under it at
  a `/` (`'@angular'`), and a `*` in it is literal. A typo throws, except in `.skip`.
- Config is per package, never per entry point: a subpath of a shared package in a call or a key throws. `secondaries`
  (`{ prune, glob, include, exclude }`) says which entry points are published, by paths relative to
  the package; on a mapping package by full names
  ([Shared packages](docs/architecture/shared-packages.md)).
- Only what the build reaches is published. `secondaries.include` publishes what nothing reaches; a
  `*` in it only matches what is listed, so files under a wildcard export need `glob: true`.
- `requiredVersion` is the one version input of a shared package; on a mapping, `version` is the
  exact version the library provides.
- `externals` win over `shared` and `sharedMappings`, and a published mapping wins over `shared`. Both
  only warn. The walk stops at an external, so what only an external imports is not shared.
- `platform` is one per build and applies to shared packages only; mappings and exposed modules are
  built for the browser.
- Every package is built in a bundle of its own. `build: 'pool'` with a `pool` label couples packages
  at runtime too, so it is the wrong tool for build speed; `build: 'all'`, for mappings only, is the
  right one ([Mapping packages](docs/architecture/mapping-packages.md)).
- `chunkFiles.relative: false` is only for a host that maintains its own import map: it breaks
  redirects, workers and symlinked node deployments ([Chunks](docs/architecture/chunks.md)).

## Writing an adapter

What an adapter must do is in [The contract](docs/contract.md), how core works with it in
[Build adapter](docs/architecture/build-adapter.md), and each field in
`src/lib/domain/core/build-adapter.contract.ts`. Start core with `init`, which resolves to a new
builder:

```ts
const fb = await federationBuilder.init({ options, adapter }); // options: NFAdapterOptions
await fb.build(); // a full build, also when called again
await fb.build({ modifiedFiles, watcher }); // rebuilds what changed
```

Its options `navigator` and `analysis` are `typescriptNavigator` and `typescriptAnalysis` from
`@softarc/native-federation/typescript`, uncalled. Watch mode can run on core's own watcher,
`createNfWatcher`, fed from `fb.inputs` through `syncNfFileWatcher`
([File watcher](docs/architecture/file-watcher.md)).

## Testing

- Unit tests live alongside source files (`.spec.ts`).
- `src/public-api.spec.ts` snapshots every entry point's exports. A surface change fails it until
  the snapshot is updated (`vitest -u`), so the change is reviewed as a diff.
- `src/lib/core/characterisation.spec.ts` records what the shared and mapping selection publishes.
  A change to its snapshot cites an id from `INTENDED_DIFFS`
  (`src/lib/core/__test-helpers__/characterisation/intended-diffs.ts`), or it is a bug. A row an
  intended diff covers is an assertion named after that id (`D2: …`).
- Specs in `src/lib/core` and `src/lib/config` run on the small navigator and analysis in
  `src/lib/config/__test-helpers__/stand-in-providers.ts`. What only a compiler knows (`extends`,
  `baseUrl`, injected imports, declaration files) is a spec of the provider, beside it in
  `src/lib/typescript`. Core end to end on the real provider: `typescript-provider.spec.ts` and
  `real-bundler.spec.ts` in `src/lib/core`.
- `src/lib/core/real-bundler.spec.ts` builds with esbuild and compares random saves with fresh builds;
  `REAL_BUNDLER_SEEDS=1,2,3` and `REAL_BUNDLER_STEPS=200` make it longer or replay a failure.
- CI runs the typecheck and the suite a second time on the TypeScript floor (see
  `verify.yml`). To repeat it locally, run the same commands, then
  `git checkout package.json pnpm-lock.yaml && pnpm install`.
- The last steps of `verify.yml` load the build and run the suite on the lowest version of
  `engines.node`. pnpm and some dev dependencies need a newer Node, so they start vitest with `node`.
- The `windows` job runs the build and the specs that use a real disk. Add a new one to its list, and
  compare paths there with `path.join` or `toPosix`.
- CI runs the suite on pushes to `main` and `v5-release` and on pull requests against either (a
  stacked PR is checked once it is retargeted), so a flaky spec blocks merges: fix it rather than
  retrying it.

## Conventions

### Imports and files

- **Always use `.js` extensions** in relative imports, also for `.ts` files.
- File names are lowercase with hyphens; contracts are `*.contract.ts`, exported through
  `src/domain.ts` or `src/internal.ts`.

### Filesystem access

- Code in `src/lib/core` and `src/lib/config` never imports `fs`, `crypto` or the glob library: it
  receives an `IoPort` (`nodeIo` in production, an in-memory port in specs). That keeps the build
  logic testable without a real disk, failure cases included. Enforced by `eslint.config.mts`.
- An exported helper that touches the filesystem takes no port, so adapters never build one; its
  `*Core` variant keeps the port and stays out of the public entry points.

### Build state

- State a build's correctness depends on lives on `FederationCache` itself, never in a
  module-private table keyed by the cache object: a copy (`{ ...cache }`) would silently lose it.
  Only state that controls how often a warning repeats may sit in such a table.

### Comments

- Be conservative: comment only what would puzzle a reader at that spot (the why), and point to a
  docs page instead of repeating it.
- Public API is the exception: an exported declaration consumers hover gets a one-line `/** */`
  when it says what the name and type do not (meaning, default, a constraint), default last.

### Before a change is ready

1. Tests sit beside the code they cover.
2. `pnpm lint`, `pnpm typecheck`, `pnpm knip`, `pnpm test` and `pnpm build` pass.
3. A change that alters a rule edits its page in `docs/architecture/`
   ([docs/README.md](docs/README.md)); README.md and this file still match the code.
4. Commits follow conventional commits (`feat:`, `fix:`, `docs:`; `!` for a breaking change), one
   feature or fix per PR.

A release is a pushed tag: `.github/workflows/release.yml` takes the version from it (a prerelease goes
to the `next` dist-tag) and stages the package on npm. The version in `package.json` is not kept up
to date.

## Debugging a build

1. Call `setLogLevel('verbose')` (from `./internal`) before `federationBuilder.init()`.
2. Look at `remoteEntry.json`, and at `nf-graph.json` for who imports what.
3. Rule out the shared cache: delete `node_modules/.cache/native-federation`, or the `cacheRoot` the
   adapter sets.
4. Check the import map in browser DevTools.

User documentation: https://native-federation.com/llms.txt
