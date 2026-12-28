# Workspace root

[Docs](../README.md) › Architecture

## Rules

- What a build writes and reads is resolved against `workspaceRoot`: the output path (which may
  also be absolute), exposed entry points, the `package.json` files `shared` and
  `versionFromPackageJson` read, the tsconfig `fromTsConfig` reads, the `entries` paths of
  `sharedMappings`, and the walk.
- Core reads nothing while a config evaluates: `fromPackageJson(from)`, `fromTsConfig(from)` and
  `versionFromPackageJson(file)` keep their file names, and normalize calls each builder's
  `get` when the build starts, with the root in its on-disk spelling. `get()`
  resolves each file against that root (an absolute one stays as it is) and reads it then. From where
  a package is looked up: see [Shared packages](shared-packages.md).
- The context is passed, never global: two builds in one process each call `get()` with their own
  root. A config that awaits `fromPackageJson(...).get({ workspaceRoot })` itself reads the files
  while it evaluates; passed un-awaited, the Promise throws. `fromTsConfig(...).get()` throws there:
  it needs the `readAliases` only core's context has.
- Any other config-time helper that must read a file anchors to the config file
  (`import.meta.dirname`, or Node resolution from `import.meta.url`), never to the working
  directory or hidden state.
- A relative `workspaceRoot` is resolved against the working directory once, during normalization.
- The output does not depend on the directory the build starts in: all of it lands in one
  directory, so `remoteEntry.json` always sits next to the files it names.
- The `tsConfig` option is resolved against `workspaceRoot` only and passed on absolute; one that
  does not exist fails the build, naming the path it resolved to.
- Core picks the alias file and the adapter's navigator reads it: the `tsConfig`, else
  `tsconfig.base.json`, else `tsconfig.json`, next to the `package.json` nearest `workspaceRoot`,
  then nearest the working directory. Without either, the build has no aliases.
- The providers receive the `tsConfig` apart from the alias file, `null` without one. Injected
  imports (`jsx`, `importHelpers`) come only from the `tsConfig`; bare imports resolve with its
  `baseUrl` and `moduleResolution`, else the alias file's.
- Aliases are read while the options are normalized, after the federation config has evaluated;
  evaluating the config reads no tsconfig.

## Why

- Build tools start core from different directories: the repository root, a project folder, or
  wherever a monorepo task runner happens to run. When some paths are read against
  `process.cwd()` and others against the workspace, the same build writes files to two places or
  reads another project's `package.json` and tsconfig, and still succeeds.
- Both adapters resolve `tsConfig` against `workspaceRoot` themselves. Trying it against the
  working directory too, or falling back to a root search when it is missing, could read a file the
  compile never sees.

## Limits

- The alias file search still reads the working directory when nothing next to the `package.json`
  nearest `workspaceRoot` qualifies.

Enforced by: `src/lib/config/project-paths.spec.ts`, `src/lib/config/resolve-shared.spec.ts`,
`src/lib/config/with-native-federation.spec.ts`, `src/lib/config/version-from-package-json.spec.ts`,
`src/lib/core/normalize-options.spec.ts`, `src/lib/core/build/bundle-exposed-and-mappings.spec.ts`
Issues: core#112, core#149, core#156, core#161, core#251
History: 4.x looked for the alias file from the working directory first, tried a relative `tsConfig`
there too, and warned on a missing one → 5.0 starts at `workspaceRoot`, and a missing `tsConfig` fails
the build. 4.x helpers read files while the config evaluated, through a global context → 5.0 normalize
reads them when the build starts. 4.14 `version: 'auto'` read the project's nearest `package.json` and
warned on a miss → 5.0 `versionFromPackageJson(file)` names the file, and a miss fails the build
Related: [Shared mappings](shared-mappings.md)
