# Shared mappings

[Docs](../README.md) › Architecture

## Rules

- A mapping is a monorepo library shared by specifier. Libraries from `node_modules` go through
  `shared`, not through mappings.
- A library is a mapping or a shared package, never both: a mapping is source that still needs
  building, `shared` holds what is built. When a mapping is published, it takes its name from
  `shared`, however `shared` declared it, and core warns once, naming the change that silences
  it. A shared package goes when its name is a
  published mapping's or that mapping's package; a shared entry point when its key is a published
  mapping's. A mapping the walk prunes takes nothing, so the shared copy stays and nothing warns.
- Every set of mapping names drops what an external matches before anything reads it: the entry
  keys and the listing before the walk, each round's reached names, and what is published. The
  overlap runs after it, once, on what is published, so a name an external also matches gets only
  the externals warning.
- `sharedMappings` is `{ packages }`, each package listing its `entries`: specifier (or a pattern
  with one `*`) -> path relative to the workspace root ([Mapping packages](mapping-packages.md)).
  It can be written by hand and needs no tsconfig. Leaving it out shares no mapping, with one info
  line; an array, the 4.x form, throws naming `fromTsConfig`.
- `fromTsConfig('tsconfig.json', base)` writes it from a tsconfig's `paths`, read with
  TypeScript's own API in the `get({ workspaceRoot })` normalize calls, so `extends` and `baseUrl`
  mean what they mean to the compiler. `withNativeFederation` keeps the builder, so a config
  reads no file and `./config` loads no TypeScript while it evaluates.
- The walk resolves a mapped specifier from the object: the lookup's entry path, resolved the way a
  module import is (a file, a file without its extension, or a folder's index file). The navigator
  resolves everything else: relative imports, installed packages and unshared aliases. A
  specifier its package excludes, or whose path names nothing, is the navigator's too, so it is
  bundled into its importer from the file the bundler's tsconfig gives.
- In the mapping table a folder path stays a folder, so everything under it counts as part of the
  mapping.
- A mapping an external matches, its key or an entry point a wildcard expands to, is dropped
  with a warning and never published: externals win ([Externals](externals.md)).
- A mapping is pruned like a shared package: one that nothing in the build reaches, directly or
  through another mapping, is not published, unless its package's `secondaries` publish it
  ([Mapping packages](mapping-packages.md)). Only value imports reach a mapping; one reached only
  by type imports is pruned ([Shared packages](shared-packages.md)), and a type-only deep import
  inside a mapping does not warn.
- Every published entry seeds the walk: what a mapping published unreached imports is reached, so
  a package or mapping only it imports is shared. A build with nothing exposed and no
  `entryPoints` needs something published unreached, mapping or shared, or it throws. Each round
  walks only the files the last one published; the package scan runs once, on the final walk.
- One file, one specifier: two published specifiers that map to one file fail the build, naming
  both and the file, also inside one package. TypeScript treats one file as one module, and a
  remote that imports both would evaluate it twice.
- One specifier that two entries produce publishes the file TypeScript resolves it to: an exact
  key beats every wildcard, then the longest prefix before `*` wins, then the key listed first.
  This holds for `glob`, `include` and the reachability walk alike: a `glob` match another entry
  owns takes that entry's path, and is dropped silently when the path names nothing. A file the
  walk reaches by path (a relative import, an unshared alias) counts for a name only when that
  name resolves to it, so a file only a weaker key names is not published, whatever the key
  order.

## Why

- Monorepo libraries are not installed packages, so there is no `package.json` dependency to
  share. If the walk resolves a mapping to one file and the bundle builds another, the build
  still succeeds but a library is bundled into the app as well as shared, and runs twice at
  runtime. Resolving mapped specifiers from the object makes the walk and the bundles read one
  source.

## Rejected

- Selecting the alias file's `paths` keys by pattern (4.x `sharedMappings: ['@org/*']`), absent
  sharing every key: what a remote published changed with any edit to the build's tsconfig, and
  a pattern that matched nothing only warned.
- Checking the object against a tsconfig (the alias-key check planned in core#149): the object
  is the source, and a key nothing imports does nothing.
- Merging the object into the navigator's aliases: TypeScript's precedence would let a longer
  unshared tsconfig key win over an object entry.
- Taking the name from `shared` before the walk for every literal entry key: a key nothing
  imports is pruned, so neither copy was published and the warning said it was built from source.
- Keeping aliases into `node_modules` out of the mappings, or stopping the walk at shared names,
  so an overlap resolves to the built copy: more rules for a config mistake that one warning
  names. Advising a mapping `.skip()` on an overlap: the walk follows an unshared alias to source
  anyway.

## Limits

- A hand-written path that differs from the adapter's tsconfig target makes core publish the
  object's file, while an unshared import of the tsconfig's file is bundled.
- An unshared alias to a mapping's file still counts the file as that mapping, so it can be
  evaluated twice ([Mapping imports](mapping-imports.md)).
- A reached specifier whose path names nothing is not shared; the navigator resolves it and it is
  bundled.
- An entry its package does not publish is inlined into what imports it, not kept bare
  (`core/build/get-bare-imports.ts`).
- A path spelled `.js` over a `.ts` file names nothing to core, which does not read `.js` as
  `.ts` the way TypeScript does; write the path as the file is named.
- Of several tsconfig targets, `fromTsConfig` writes the first; TypeScript falls back to the next
  when the first does not resolve. Put the target to publish first.
- An alias of an installed or built package is walked as source; under `fromTsConfig(...)` it
  becomes a mapping and takes the name from `shared`. Whether the install is hoisted or linked
  changes what the walk counts ([Shared packages](shared-packages.md), Limits). Remove the alias
  to share the built copy.
- A published mapping takes the whole shared package, so a subpath no mapping names
  (`@org/sdk/internal` beside a `'@org/sdk'` key) is published by nothing; the mapping's name
  keeps it bare and `strictImports` fails the build on it. Map it too, for example with a
  `'@org/sdk/*'` paths key, and when only an installed package imports it, include it:
  `.patch(['@org/sdk/*'], { secondaries: { include: ['@org/sdk/internal'] } })`. A package's
  imports never reach a mapping.
- The overlap shows only after the walk, and the walk reads the installed copy of a library a
  mapping takes whenever anything reaches it (`include`, `prune: false`, or an installed package
  that imports it): what only that copy imports can be shared.

Enforced by: `src/lib/typescript/from-ts-config.spec.ts`,
`src/lib/config/resolve-mappings.spec.ts`, `src/lib/config/select-mappings.spec.ts`,
`src/lib/config/project-paths.spec.ts`, `src/lib/core/normalize-options.spec.ts`,
`src/lib/config/validate-mappings.spec.ts`, `src/lib/config/get-used-dependencies.spec.ts`,
`src/lib/config/expand-mappings.spec.ts`, `src/lib/config/remove-unused-deps.spec.ts`,
`src/lib/config/discovery/published-mappings.spec.ts`,
`src/lib/config/discovery/walk-imports.spec.ts`, `src/lib/config/drop-mapped-shared.spec.ts`,
`src/lib/core/characterisation.spec.ts` (D3, D35, D37, D39, D40, D41, D49, D50),
`src/lib/typescript/tsconfig.spec.ts`, `src/entry-points.spec.ts`
Issues: core#102, core#135, core#149, core#163
History: two keys on one target, the later key wins and the earlier is never shared → 5.0 both are
published, with a warning when they sit in different packages → 5.0 two specifiers on one file fail
the build (D37). One specifier from two keys, the later key wins → 5.0 the file TypeScript resolves
it to (D40); a file reached by path under a weaker key no longer publishes the name that key spells
there. A mapping an external also matches is published → 5.0 externals win, the mapping is dropped
with a warning. `sharedMappings` selected the alias file's keys by pattern, absent sharing every key
and unmatched patterns warning → 5.0 `{ packages }` with explicit `entries`, absent sharing none
(D3), no check against a tsconfig; the walk resolves mapped specifiers from it. A mapping kept
unreached was not walked, so what only it imported was inlined, and the no-seed check ignored it →
5.0 every published entry seeds the walk (D49). A library both a mapping and a shared package
published both → 5.0 the mapping takes it, with a warning (D50).
Related: [Workspace root](workspace-root.md), [Shared packages](shared-packages.md),
[Published imports](published-imports.md), [Mapping packages](mapping-packages.md),
[Mapping imports](mapping-imports.md), [TypeScript dependency](typescript-dependency.md)
