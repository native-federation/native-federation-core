# Workspace root

[Docs](../README.md) › Architecture

## Rules

- What a build writes and reads is resolved against `workspaceRoot`: the output path (which may
  also be absolute), exposed entry points, the `packageJson` option, the `package.json` files
  `shared` reads, the tsconfig used for shared mappings, and the scan for unused dependencies.
- Core reads nothing while a config evaluates: `fromPackageJson()` records its `projectPath`
  values as data, and normalize resolves each against `workspaceRoot` when the build starts. They
  become absolute, so the dependency lookups that start there walk their real parent folders.
  Without one, the folder of the `packageJson` option is read, else `workspaceRoot`.
- A config-time helper that must read a file anchors to the config file (`import.meta.dirname`, or
  Node resolution from `import.meta.url`), never to the working directory or hidden state.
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
`src/lib/config/with-native-federation.spec.ts`, `src/lib/core/normalize-options.spec.ts`, `src/lib/core/build/bundle-exposed-and-mappings.spec.ts`
Issues: core#112, core#149, core#156, core#161, core#251
History: two alias-file lookup orders, the working directory first; a relative `tsConfig` also
tried against the working directory, a missing one warning and falling back; no `package.json`
above either base throws → 5.0 one lookup order, nearest `workspaceRoot` first, no aliases
without either; `tsConfig` against `workspaceRoot` only, a missing one fails the build (D20);
a process-global config context (workspace root, `packageJson`) that `share()`, `shareAll()` and
`inferProjectPath` read while a config evaluated, queued so parallel loads did not see each other's
→ 5.0 normalize reads every `projectPath` when the build starts; the context and `inferProjectPath`
are gone
Related: [Shared mappings](shared-mappings.md)
