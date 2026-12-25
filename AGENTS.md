# Native Federation Core - AI Assistant Guide

## Project Overview

**Native Federation** is a browser-native implementation of the Module Federation mental model for building Micro Frontends. Unlike webpack Module Federation, this library is **framework-agnostic** and **build-tool-agnostic**, leveraging browser-native technologies like **ES Modules** and **Import Maps**.

### Key Concepts

- **Remote**: A separately built and deployed application that exposes ES modules for consumption by other apps
- **Host**: An application (shell) that loads remotes on demand at runtime
- **Shared Dependencies**: Libraries shared between host and remotes to avoid duplicate downloads
- **Import Maps**: Browser-native technology used to map module specifiers to URLs
- **remoteEntry.json**: Metadata file generated during build containing information about exposed modules and shared dependencies

### Technology Stack

- Written in TypeScript with ES Modules (`.js` extensions in imports)
- Provides build-time helpers for federating apps via a build-tool adapter (e.g. esbuild)
- **Built with raw esbuild** (`esbuild.config.mjs`) for JS, plus `tsc` for `.d.ts` declarations
- Single package published from the repository root; managed with pnpm
- Testing with Vitest, run in CI (`.github/workflows/verify.yml`)
- Runs on Node 22 and newer: `engines.node` in `package.json`
- `typescript` is a runtime dependency ranged `>=5.0.0 <7`, imported only in `src/lib/typescript`:
  by the TypeScript providers, and by `fromTsConfig(...).get()`
  ([TypeScript dependency](docs/architecture/typescript-dependency.md))

## Repository Structure

This is a **single-package repository** published as `@softarc/native-federation`.

```
/
├── package.json          → @softarc/native-federation (exports → ./dist/*)
├── esbuild.config.mjs    → raw esbuild build (1:1 transpile, bundle: false)
├── tsconfig.json         → base compiler options
├── tsconfig.build.json   → emitDeclarationOnly → dist
├── tsconfig.spec.json    → test typings
├── eslint.config.mts
├── vite.config.ts        → vitest config
├── docs/                → architecture topics (map: docs/README.md)
├── src/                  → library source
└── dist/                 → build output (gitignored)
```

### Build

- `pnpm build` → runs `node esbuild.config.mjs` (transpiles every `src/**/*.ts`
  to a mirrored `dist/**/*.js`, preserving `./*.js` import specifiers) then
  `tsc -p tsconfig.build.json` (emits matching `.d.ts` files only).
- `pnpm typecheck` → `tsc -p tsconfig.build.json --noEmit --emitDeclarationOnly false` (TypeScript
  5.0 rejects `--noEmit` next to `emitDeclarationOnly`), then `tsc -p tsconfig.spec.json --noEmit`
  for specs, which the build config excludes and vitest never typechecks. It also includes
  `__test-helpers__`, so a helper no spec imports yet is checked too.
- `pnpm lint` → `eslint src`.
- `pnpm test` → `vitest`, run in CI three times: as is, on the TypeScript floor and on the Node floor.

esbuild does **not** emit declarations, so `tsc` owns `.d.ts` generation. Both
write into `dist/` with `rootDir: src`, so JS and types land side by side.

### Package exports (via `package.json` exports)

- `.` - The build API: `federationBuilder` (its `init` resolves to a new builder), plus
  everything `./domain` exports
- `./config` - Configuration utilities: `withNativeFederation`, `fromPackageJson`, `fromTsConfig`,
  `versionFromPackageJson`
- `./domain` - Type definitions and contracts (browser-safe)
- `./internal` - Adapter-facing helpers (`matchesName`, the file watcher, `toDiskCase`), the
  two derived views adapters read, `NormalizedFederationConfig` and `DeclaredFederationConfig`,
  and the provider types; not for app configs, may change between minors
- `./typescript` - The TypeScript providers adapters pass as `navigator` and `analysis`; besides
  `fromTsConfig(...).get()`, the only code that loads TypeScript

See [Public API](docs/architecture/public-api.md).

### Core responsibilities

- Parse and normalize federation configuration from `federation.config.mjs`
- Determine what the bundler leaves bare: dependencies (shared packages and mappings) and externals
- Bundle shared dependencies separately for caching
- Bundle exposed modules (remote entry points)
- Handle shared mappings (monorepo-internal libraries)
- Generate `remoteEntry.json` metadata files
- Manage federation cache for performance

**Important files**:

- `src/lib/core/federation-builder.ts` - Main API: `init()`, `build()`, `close()`
- `src/lib/core/build/build-for-federation.ts` - Initial build orchestration
- `src/lib/core/build/rebuild-for-federation.ts` - Incremental rebuild logic (watch mode)
- `src/lib/core/build/bundle-shared.ts` - Bundles shared dependencies
- `src/lib/core/build/bundle-exposed-and-mappings.ts` - Bundles shared mappings and exposed modules
- `src/lib/domain/core/build-adapter.contract.ts` - The adapter contract
- `src/lib/core/cache/` - Shared cache (on disk) and federation cache (in memory)
- `src/lib/core/output/` - `remoteEntry.json` assembly, output checks
- `src/lib/config/with-native-federation.ts` - Configuration normalization
- `src/lib/config/check-config.ts` - Throws on unknown options and removed top-level ones
- `src/lib/config/from-package-json.ts` - the `fromPackageJson()` builder
- `src/lib/config/resolve-shared.ts` - Reads `shared` in normalize
- `src/lib/typescript/from-ts-config.ts` - the `fromTsConfig()` builder, exported from `./config`
- `src/lib/config/resolve-mappings.ts` - Reads and checks `sharedMappings` in normalize
- `src/lib/config/select-mappings.ts` - The mapping lookup, table and package grouping
- `src/lib/config/package-secondaries.ts` - Lists a shared package's entry points by its `secondaries`
- `src/lib/config/discovery/published-packages.ts` - What the walk publishes of each shared package
- `src/lib/config/discovery/published-mappings.ts` - What a mapping package publishes
- `src/lib/config/discovery/walk.ts` - The walk from the starting files, `createWalk`
- `src/lib/utils/package/` - Resolves a shared entry point to the file it bundles
- `src/lib/domain/core/providers.contract.ts` - The navigator and analysis contracts
- `src/lib/config/discovery/walk-imports.ts` - The walk over the navigator's imports
- `src/lib/typescript/` - The TypeScript providers behind `./typescript`, and `fromTsConfig`

## Architecture

Writing a remote or an adapter, or changing what `remoteEntry.json` means: open
[The contract](docs/contract.md) first.

Each page in `docs/architecture/` describes how one part of core works today. A PR that changes a
rule edits its page; a PR that replaces a design also appends to History and moves the old design
to Rejected. Open the page before changing what it covers. This table mirrors
[docs/README.md](docs/README.md). Terms (external, dependency, the walk, published) are defined in
the [Glossary](docs/glossary.md).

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
| [Output files](docs/architecture/output-files.md)                   | reading, hashing or post-processing built files, listing what a build wrote, or `graph`  |
| [Published imports](docs/architecture/published-imports.md)         | an unresolved-import message, `strictImports` or the barrel rule is involved             |
| **4. Across builds**                                                |                                                                                          |
| [Shared cache](docs/architecture/shared-cache.md)                   | changing the shared cache key, layout or invalidation, or what a failed shared run keeps |
| [File watcher](docs/architecture/file-watcher.md)                   | watch mode misses saves or never settles, or touching the watcher                        |
| **5. Packaging**                                                    |                                                                                          |
| [Public API](docs/architecture/public-api.md)                       | adding, removing or renaming an export                                                   |
| [TypeScript dependency](docs/architecture/typescript-dependency.md) | changing the `typescript` range or using a newer TypeScript API                          |

## Configuration

### `federation.config.mjs` Structure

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
    strictImports: true, // Default: a full build fails on a bare import remoteEntry.json does not declare; rebuilds warn
    importGraph: false, // Default; true adds who imports what to remoteEntry.json, for debugging
  },
});
```

### Option notes

- **`version`** (top level): the app's own version in remoteEntry.json, a string or
  `versionFromPackageJson(file?)`; not the version of a shared package.
- An unknown option throws, naming the ones that go there, after the removed 4.x options. A new
  option goes in its type and in the table of `check-config.ts`, or the typecheck fails.
- **`requiredVersion`**: the one version input; it gives the record its `version` and its range.
  `'auto'` (default): `fromPackageJson` writes the declared range when semver reads it; otherwise
  (a protocol value, an undeclared or hand-written key), `~` on the installed version, floored. A
  semver range stays as written. `{ version, range, floor }` derives the range (`'exact'`, `'^'`,
  `'~'` default; `floor` default `true`: `^17.0.0`, `~17.3.0`); its `version` overrides the
  installed one and is published as the record's. Every range must admit the record's version,
  or the build fails. `version` on a shared package, a non-semver string, `''` and
  `range: 'minor'`/`'patch'` throw. A mapping's `version` is exact, what the library provides.
  A declared package is looked up as Node would from the folder of the `package.json` declaring it,
  any other key from the workspace root; one that is not installed throws.
- **`singleton`** / **`strictVersion`**: one instance of a dependency / throw on a version mismatch.
- Config is per package: a shared package is one key, and its entry points take its config. A
  mapping package is one key of `sharedMappings.packages`, and its `entries` take its config
  ([Shared packages](docs/architecture/shared-packages.md),
  [Mapping packages](docs/architecture/mapping-packages.md)).
- **`secondaries`**: `{ prune, glob, include, exclude }`, paths relative to the package (`'.'` is
  the main entry); on a mapping package, full names. `prune: false` publishes every explicit
  `exports` entry of a package something reaches; `glob` lists the files under its wildcard exports;
  `include` publishes a path nothing reaches: an exact path is listed, a `*` in it lists nothing and
  only matches what is listed; `exclude` always wins, and a full name in it (`'rxjs/ajax'` on `rxjs`)
  warns. A reached entry point is published unless excluded. A `.patch` merges it deeply. Any other
  key, `includeSecondaries` in any shape and a subpath key throw, naming it. A mapping package lists
  its literal entry keys, with `glob` the matches of its `*` entries on disk; an exact `include` must
  resolve through an entry of its own
  package. Every published entry seeds the walk.
- **`platform`**: top-level only, `'browser'` (default) or `'node'`; one per build. Every shared
  bundle, the walk and the `exports` conditions use it. A `platform` on a shared package, a
  `.patch`/`.override`, the base cfg or a custom entry throws, naming the top-level field; a
  mapping refuses it (mappings and exposed modules are built for the browser).
- **`chunks`** / **`build`**: code splitting is a property of a bundle, set per package
  (`fromPackageJson(…, { chunks })`, `fromTsConfig(…, { chunks })`, default `true`); a top-level
  `chunks` throws, and the exposed bundle always splits. Every package, shared or
  mapping, is built in a bundle of its own (`build: 'package'`, the default); `build: 'pool'` builds
  the packages of one `pool` label in one bundle, so unshared code they share is split out
  once. The packages of one bundle must agree on `chunks` (unset counts as `true`), and a pool's on
  `shareScope` (a package's, else the top-level one), or the build throws. A `pool` label, with or
  without `build: 'pool'`, in two scopes warns: the runtime forms one pool per scope. A pool of
  shared packages and mappings warns: they are never built in one bundle. Any other `build` throws.
- **`build: 'all'`**: on any mapping, usually the `fromTsConfig` base, builds every mapping that sets
  no `build` in one bundle, for adapters that compile per bundle; `build: 'package'` keeps a library
  out. It is no way to share state, and a pool is the wrong tool for build speed
  ([Mapping packages](docs/architecture/mapping-packages.md#limits)).
- **`fromPackageJson(from, base?)`**: `from` names one `package.json` file or several, relative to
  the workspace root, the first declaring file winning. Normalize calls its `get({ workspaceRoot })`
  when the build starts, which reads the files, replays the calls and returns the plain
  `{ packages, custom }` object; a hand-written object takes the same path. The calls apply in the
  order written: `.only(names)` narrows, `.skip` removes, `.patch` merges field by field,
  `.override` starts the package over and adds it. The runtime packages are an implicit first
  `.skip`. A name is a package key: it covers the keys under it at a `/` (`'@angular'`), and a `*`
  in it is literal. A name in `.only`, `.patch` or `.override` that matches no dependency of the
  files throws (in `.skip` only one with a `*`). A call names whole packages: a subpath in it throws,
  naming `secondaries`. `.filter()` throws, naming `.only`.
- **`fromTsConfig(from, base?)`**: `from` names one tsconfig relative to the workspace root; its
  `get({ workspaceRoot })`, which normalize calls, writes `{ packages }`, one package per `paths`
  key with its first target as `entries`. Its calls read like `fromPackageJson`'s: names are
  package keys, a `*` literal; `.only`, `.skip`, `.patch` in call order. A name inside a package
  throws, naming a paths key of its own, the package and the `.patch` exclude; `.package()` of a
  name a `*` key yields throws, naming a paths key of its own (`.package()` groups keys, it does
  not carve a library out of a `*` key). A name no paths key yields throws as a typo (`.skip`
  never).
  `mappingsFromWorkspace()` and a `sharedMappings` array throw, naming it.
- **`custom`**: `fromPackageJson('package.json').custom({ name: { entryPoint, version } })` shares
  one file with no package around it (`packageInfo` throws); `prune: false` publishes it unreached.
- **`packageJson`**: on an `.override` or a hand-written key, places that package
  by its own package.json, such as a vendored copy's; in `.patch()` or the base cfg it throws.
- **`preload`**: on a shared package or a mapping, asks the runtime to fetch it, with the
  `eagerChunks` its record lists, once the import map is in place, before anything imports it.
- **`externals`**: specifiers left bare and never published; something else provides them. The walk
  stops at them, so what only an external imports is not shared. Externals win: a name also in
  `shared` or `sharedMappings` is not built or published, and core warns. A chunk import is
  relative by default; with `chunkFiles.relative: false` a chunk stem equal to an external fails
  the build, and a wildcard never covers a chunk.
- **`features.strictImports`**: on by default; a full build fails on a bare import
  `remoteEntry.json` does not declare. Rebuilds always warn.
- **`features.importGraph`**: off by default; adds `graph` to `remoteEntry.json`, per built script
  what it imports, the bundle that wrote it and whether it is a chunk. A debug option, meant for
  devtools: it shows how the app is built, `graph` can show a source file's name, and its shape
  may change in a minor ([Output files](docs/architecture/output-files.md)).
- **`chunkFiles.prefix`**: what every chunk's file name starts with, `<prefix><hash>`; letters,
  digits, `.`, `_` and `-` only, not starting with `.`, and may be empty.
- **`chunkFiles.relative`**: `true` by default, and chunk imports stay relative (`./chunk-x.js`).
  `false`, for a host that maintains its own import map, writes every chunk import as the file stem
  (`chunk-x`); `chunkImports` in `remoteEntry.json` and `importmap.json` map it (so the latter serves
  one remote); a stem equal to a shared, mapped or external name fails the build. The code then
  needs an import map wherever it runs, server included, and redirects, symlinked node deployments
  and workers break it ([Chunks](docs/architecture/chunks.md)).
- **`sharedMappings`**: `{ packages }`, each value a config plus `entries` (specifier or one-`*`
  pattern -> path relative to the workspace root, a `*` key's path with a `*` too); it can be
  written by hand and needs no tsconfig. The walk resolves mapped specifiers from it. Two
  published specifiers on one file
  throw. A published name fails the build only when it is not a barrel, has a `:`, or has an
  empty, `.` or `..` segment; npm naming is not required. A published mapping also in `shared`
  takes the name: `shared` drops it, and core warns.
- **`fromTsConfig(...).package(name, cfg?)`**: moves every entry at or under `name` into one
  mapping package (one config, one version, one bundle), from the base in call order.

## Writing an adapter

Detail lives in `src/lib/domain/core/build-adapter.contract.ts`; the why in
[Build adapter](docs/architecture/build-adapter.md) and [Externals](docs/architecture/externals.md).

Start core with `init`, which resolves to the builder:

```ts
const fb = await federationBuilder.init({ options, adapter }); // options: NFAdapterOptions
await fb.build(); // full build; later calls rebuild what changed
```

- A value that changes when a different adapter builds the same app is an adapter option; one
  that changes when the same adapter builds a different app is a `federation.config.mjs` field.
  Never both, and no adapter option overrides a config field.
- Pass core only the run facts it reads (`NFAdapterOptions`); logging, watching (linked deps
  included), ports and bundler settings stay in the adapter. Hold an `NFAdapterOptions` in your
  own options type, never extend it.
- Pass the providers: `navigator: typescriptNavigator, analysis: typescriptAnalysis` from
  `@softarc/native-federation/typescript`, uncalled. Core calls each at most once per normalize,
  only when the build needs it, and throws naming the field when it is missing.
- Write ESM, flat into `outdir`; core reads only ESM syntax.
- `build` returns every file it wrote, chunks, source maps and assets included, on a rebuild too,
  and its `inputs` (absolute, per bundle, may be empty): an `NFBundleResult`.
- List in `inputs` the config files a bundle read too, the tsconfig `extends` chain included: a
  rebuild skips a bundle whose `inputs` miss the changed file.
- Pass core's watcher (`createNfWatcher`) to `fb.build({ modifiedFiles, watcher })`, one watcher
  per builder, so a rebuild tells a created file from an edited one.
- Report each output's `kind` and, on an entry, its `entry`: a dynamically imported module is a
  `'chunk'`, a source map or a worker an `'asset'`. Core names chunks and production entries.
- Read `bareImports` the way `matchesName` does; widen bundler externals that match exactly.
- Imports the adapter adds itself go in `NFBuildAdapter.externals`; `init` adds them to the config's
  externals.
- Core reads nothing while a config evaluates: normalize calls the `get({ workspaceRoot })` of
  `fromPackageJson(...)`, whose files are relative to the workspace root. Any other config-time
  helper that must read a file anchors to the config file (`import.meta.dirname`), never cwd.
- `setup` receives `NFBundleOptions` (`NFBuildAdapterOptions` is its deprecated alias): copies of
  the entry points sorted by `outName`, and no tsconfig, dev flag or cache. Take those, and your
  bundler cache, when the adapter is created.
- `sharedCacheKey` is required (`federationBuilder.init` rejects an adapter that still sets the
  old `externalsCacheKey`); implement `cacheData` only if you need data from a cached build.
- Core passes `resolveMappingImport` to mapping and exposed bundles when anything is mapped: call
  it from your resolve hook, for that bundle only and for the relative imports of every file in
  `modifiedFiles`, and never reset it. A bundle core does not build takes
  `fb.createMappingImportResolver()` at the start of each of its runs
  ([Mapping imports](docs/architecture/mapping-imports.md)).
- Core owns its cache: pass the folder as `cacheRoot` (not the workspace root or above it) and
  keep your own caches outside `<cacheRoot>/<name>`.
- Follow the seed-or-check rule for every bundle you build yourself with core's `bareImports`
  ([Build adapter](docs/architecture/build-adapter.md)).
- Prove the contract in CI with a real full build and one rebuild through `fb.build()`, from an
  empty `cacheRoot`: the full build throws on a broken rule, the rebuild warns. Check that a file
  only a plugin reads is in `fb.inputs`, and name it in the rebuild's `modifiedFiles` so the
  rebuild builds its bundle. After a save that flips a deep import (a barrel drops a name another
  library deep-imports) and after one that skips a bundle, `remoteEntry.json` and every listed file
  equal a fresh full build's ([Build adapter](docs/architecture/build-adapter.md)).

## Watch mode

During development builds core can emit build notifications, and `rebuildForFederation()`
re-bundles only what changed: each mapping bundle and the exposed bundle is an island, rebuilt
when a modified file is in its `inputs`, a recorded resolver decision flips, its last build failed,
or a file is created or deleted near it. Adapters can drive their rebuild loop with core's watcher
([File watcher](docs/architecture/file-watcher.md)), fed from `fb.inputs` through
`syncNfFileWatcher`. A consumer that only uses the `onChange` listener must still call `clear()`,
or the dirty set grows for the process lifetime.

**Key files**:

- `src/lib/domain/core/build-notification-options.contract.ts` - Contract for notifications
- `src/lib/core/build/rebuild-for-federation.ts` - Incremental rebuild logic
- `src/lib/core/build/select-islands.ts` - Which mapping and exposed bundles a rebuild builds
- `src/lib/utils/file-watcher.ts` - `createNfWatcher` / `syncNfFileWatcher`

## Testing

- Unit tests use Vitest and live alongside source files (`.spec.ts`).
- Run with `pnpm test` (`vitest`).
- `src/public-api.spec.ts` snapshots every entry point's exports. A surface change fails it until
  the snapshot is updated (`vitest -u`), so the change is reviewed as a diff.
- `src/lib/core/characterisation.spec.ts` records what the shared and mapping selection publishes.
  A change to its snapshot cites an id from `INTENDED_DIFFS`
  (`src/lib/core/__test-helpers__/characterisation/intended-diffs.ts`), or it is a bug. A row an
  intended diff covers is an assertion named after that id (`D2: …`).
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

## Common Patterns & Conventions

### Import Paths

- **Always use `.js` extensions** in imports, even for `.ts` files (ESM requirement)
- Relative imports for same-package files: `'./utils/logger.js'`
- Consumers import via the package name: `'@softarc/native-federation/domain'`

### Contracts (Domain Types)

- Type definitions are in `src/lib/domain/`
- Organized by concern: `core/`, `config/`, `utils/`
- Files named `*.contract.ts` contain interfaces and types
- Exported via `src/domain.ts`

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

### Error Handling

- Custom errors in `src/lib/utils/errors.ts`
- `AbortedError` for cancellation scenarios
- Descriptive error messages with context

### Logging

- Centralized logger in `src/lib/utils/logger.ts`
- Levels: `info`, `notice`, `warn`, `error`, `verbose` (shown only in verbose mode)
- Performance measurements with `logger.measure(start, message)`

### File Naming

- Source files: lowercase with hyphens (e.g., `build-for-federation.ts`)
- Test files: same name with `.spec.ts`
- Contract files: `*.contract.ts`
- Utility files grouped in `utils/` directories

## Common Tasks for AI Assistants

### Adding a New Feature

1. Add implementation files in `src/lib/`
2. Export from appropriate entry point (`index.ts`, `config.ts`, etc.)
3. Add tests alongside implementation
4. Update types in `domain/` if needed
5. Run `pnpm lint` and fix issues
6. Run `pnpm build` to verify it compiles and emits declarations
7. Comments are fine but be very conservative. Only comment what's really important (the why).
   Public API is the exception: an exported declaration consumers hover gets a one-line `/** */`
   when it says what the name and type do not (meaning, default, a constraint), default last.
8. If the change alters a rule, edit its page in `docs/architecture/`; if it replaces a design,
   also append to History and move the old design to Rejected ([docs/README.md](docs/README.md)).

### Debugging Build Issues

1. Check `federation.config.mjs` configuration
2. Verify externals are properly excluded
3. Check the shared cache in `node_modules/.cache/native-federation`
4. Enable verbose logging with `setLogLevel('verbose')` (`./internal`) before `federationBuilder.init()`
5. Look at generated `remoteEntry.json` files
6. Check the import map in browser DevTools

### Understanding the Build Flow

1. Start at `src/lib/core/federation-builder.ts`
2. Follow `buildForFederation()` for initial build
3. Follow `rebuildForFederation()` for incremental builds
4. Check `bundleShared()` for shared dependency bundling
5. Check `bundleExposedAndMappings()` for exposed module bundling
6. See `writeFederationInfo()` (`src/lib/core/output/`) for remoteEntry.json generation

## Version Management

- Version is managed in the root `package.json`
- Uses conventional commits for changelog generation
- Release process: update version, build, publish to npm (published from root, `files: ["dist"]`)

## External Dependencies & Ecosystem

This core library is designed to work with:

- **[@softarc/native-federation-orchestrator](https://github.com/native-federation/orchestrator)** - Runtime orchestrator that loads the `remoteEntry.json` output of this library into a host page (replaces the former `@softarc/native-federation-runtime`/`-node` packages)
- **[@softarc/native-federation-esbuild](https://github.com/native-federation/esbuild-adapter)** - esbuild adapter (separate repo)
- **[@angular-architects/native-federation](https://www.npmjs.com/package/@angular-architects/native-federation)** - Angular-specific integration

This package covers the **build side** only; runtime loading of remotes is handled by the orchestrator. The core library is intentionally low-level and agnostic; higher-level integrations provide framework-specific conveniences.

## Code Quality & Best Practices

- **Lint code**: `pnpm lint` (uses ESLint with TypeScript rules)
- **Type check**: `pnpm typecheck`
- **Conventional commits**: Use `feat:`, `fix:`, `docs:`, etc.
- **Keep PRs focused**: One feature or fix per PR
- **Update docs**: Keep README.md, AGENTS.md and `docs/` in sync with code changes

## Resources

- Main README: `/README.md` - User-facing documentation or the documentation website: https://native-federation.com/llms.txt
- Architecture topics: `/docs/README.md`
- Glossary: `/docs/glossary.md`
- Contributing guide: `/CONTRIBUTING.md` - Contribution guidelines
- Examples: See README for links to example repositories
- Angular blog: https://www.angulararchitects.io (articles on Module Federation)
