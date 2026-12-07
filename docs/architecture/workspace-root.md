# Workspace root

[Docs](../README.md) › Architecture

## Rules

- What a build writes and reads is resolved against `workspaceRoot`: the output path (which may
  also be absolute), exposed entry points, the `packageJson` option, the `package.json` a config's
  `share()` calls read, the tsconfig used for shared mappings, and the scan for unused
  dependencies.
- A relative `projectPath` given to `fromPackageJson()`, `share()` or `shareAll()` is resolved
  against `workspaceRoot`, or the working directory when none is set. It becomes absolute either
  way, so the dependency lookups that start there walk its real parent folders.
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

- The config context (workspace root, `package.json`) is process-global, because a config file
  reads it while it evaluates. v5 can pass it explicitly instead.
- The alias file search still reads the working directory when nothing next to the `package.json`
  nearest `workspaceRoot` qualifies.

Enforced by: `src/lib/config/configuration-context.spec.ts`,
`src/lib/config/project-paths.spec.ts`, `src/lib/config/share-utils.spec.ts`,
`src/lib/core/normalize-options.spec.ts`, `src/lib/core/build/bundle-exposed-and-mappings.spec.ts`
Issues: core#112, core#149, core#156, core#161, core#251
History: two alias-file lookup orders, the working directory first; a relative `tsConfig` also
tried against the working directory, a missing one warning and falling back; no `package.json`
above either base throws → 5.0 one lookup order, nearest `workspaceRoot` first, no aliases
without either; `tsConfig` against `workspaceRoot` only, a missing one fails the build (D20)
Related: [Shared mappings](shared-mappings.md)
