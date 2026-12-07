# Shared mappings

[Docs](../README.md) › Architecture

## Rules

- A mapping is a monorepo library shared through tsconfig `paths`. Libraries from `node_modules`
  go through `shared`, not through mappings.
- Mappings come from the `paths` of the alias file core picks ([Workspace root](workspace-root.md)
  says which), read by the navigator the adapter passes. The `./typescript` navigator reads it
  with TypeScript's own API, so `extends` and `baseUrl` mean exactly what they mean to the
  compiler.
- `withNativeFederation` only records the selection; the `paths` are read and matched while the
  options are normalized. `./config` therefore loads no TypeScript.
- A `paths` target may be a file, a folder (its index file is the entry point) or a file without
  its extension, which is resolved the way a module import is; a folder is never narrowed to its
  index file.
- `sharedMappings` selects from those keys by pattern, optionally with per-mapping settings;
  leaving it out shares every key, and an empty list shares none.
- A mapping an external matches, its key or an entry point a wildcard expands to, is dropped
  with a warning and never published: externals win ([Externals](externals.md)).
- A mapping is pruned like a shared package: one that nothing in the build reaches, directly or
  through another mapping, is not published, unless the config keeps it. Only value imports reach
  a mapping; one reached only by type imports is pruned
  ([Shared packages](shared-packages.md)), and a type-only deep import inside a mapping does not
  warn.
- Each selected key is an entry of its own. Normalize resolves every entry's package once, after
  pruning and wildcard expansion, so an expanded entry resolves by its own name, and holds the
  mappings by package: one config per package, with its entries as specifier -> file
  ([Mapping packages](mapping-packages.md)).
- Two keys on one target are two entries, and both are published. When they sit in different
  packages, normalize warns once per file: a remote that imports both evaluates the file twice.
  Targets are compared as normalize holds them, so a folder and its index file are two files.
  Two specifiers of one package on one file stay quiet, but with `chunks: false` each inlines the
  file, so a remote that imports both evaluates it twice ([Chunks](chunks.md), Limits).
- One specifier that two keys produce publishes the file TypeScript resolves it to: an exact key
  beats every wildcard, then the longest prefix before `*` wins, then the key listed first. This
  holds for wildcard expansion, kept mappings and the reachability walk alike.
- A pattern that selects nothing, or a tsconfig without the expected `paths`, is reported rather
  than publishing no mappings silently.
- Without a tsconfig there are no mappings; a `sharedMappings` pattern is then reported as
  selecting nothing.

## Why

- Monorepo libraries are not installed packages, so there is no `package.json` dependency to
  share. If core reads `paths` from a different file, or interprets them differently than the
  compiler does, the build still succeeds but a library is bundled into the app as well as
  shared, and runs twice at runtime.

## Limits

- Changing the `paths` of the build's tsconfig changes what a remote publishes.
- Of several targets, core reads the first; TypeScript falls back to the next when the first does
  not resolve. Put the target to publish first. A specifier that exists only under a later target
  is not shared and is bundled into the app. Pinned in `mapped-paths.spec.ts`.

Enforced by: `src/lib/config/project-paths.spec.ts`, `src/lib/config/mapped-paths.spec.ts`,
`src/lib/config/declared-mappings.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/config/mapping-utils.spec.ts`, `src/lib/config/validate-mappings.spec.ts`,
`src/lib/config/get-used-dependencies.spec.ts`, `src/lib/config/expand-mappings.spec.ts`,
`src/lib/config/remove-unused-deps.spec.ts`, `src/lib/core/characterisation.spec.ts` (D37, D39, D40, D41),
`src/lib/typescript/tsconfig.spec.ts`, `src/entry-points.spec.ts`
Issues: core#102, core#135, core#149, core#163
History: two keys on one target, the later key wins and the earlier is never shared → 5.0 both
are published, with a warning when they sit in different packages (D37). One specifier from two
keys, the later key wins → 5.0 the file TypeScript resolves it to (D40). A mapping an external
also matches is published → 5.0 externals win, the mapping is dropped with a warning
Related: [Workspace root](workspace-root.md), [Shared packages](shared-packages.md),
[Published imports](published-imports.md), [Mapping packages](mapping-packages.md),
[Mapping imports](mapping-imports.md), [TypeScript dependency](typescript-dependency.md)
