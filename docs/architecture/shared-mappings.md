# Shared mappings

[Docs](../README.md) › Architecture

## Rules

- A mapping is a monorepo library shared by specifier. Libraries from `node_modules` go through
  `shared`, not through mappings: a path whose real file, seen from the workspace
  root, lies in `node_modules` publishes nothing. A workspace library linked there is a mapping.
- A library is a mapping or a shared package, never both: a mapping is source that still needs
  building, `shared` holds what is built. A published mapping takes its name from `shared`, however
  `shared` declared it, and core warns once, naming the change that silences it. A shared package
  goes when its name is a published mapping's or that mapping's package; a shared entry point when
  its key is a published mapping's. A mapping the walk prunes takes nothing, so the shared copy
  stays and nothing warns.
- `sharedMappings` is `{ packages }`, each package listing its `entries`: specifier (or a pattern
  with one `*`) -> path relative to the workspace root ([Mapping packages](mapping-packages.md)).
  It can be written by hand and needs no tsconfig. Leaving it out shares no mapping, with one info
  line; an array, the 4.x form, throws naming `fromTsConfig`.
- `fromTsConfig('tsconfig.json', base)` writes it from a tsconfig's `paths`, read by the adapter's
  analyzer, so `extends` and `baseUrl` mean what they mean to the compiler. It reads in the `get`
  that normalize calls, through the `readAliases` of its context, so evaluating a config reads no
  file. It reads the file it names, whatever tsconfig the build compiles with; without an `analyzer` in
  `NFAdapterOptions` it throws. A `get` that wraps `fromTsConfig(...)` hands the whole context on,
  `readAliases` included, which the type of `get` leaves out.
- Core finds the file of an entry path itself (`moduleFileOf`), for the walk, a `glob` and an `include`
  alike: a file, a file without its extension, or a folder; else a path to a missing `.js` finds its
  `.ts` or `.tsx`. In a folder that is its TypeScript index file; else the first ES module its
  `package.json` names for the browser, in `exports['.']` (the first condition that matches), `browser`
  (a string), `module`, `main`; else a script index file.
- A file `package.json` names is an ES module by its extension, a `.js` by its `import` and `export`,
  whatever `type` says. CommonJS, no script and a missing file are passed over.
- The walk resolves a mapped specifier from the object, and the analyzer resolves everything else:
  relative imports, installed packages and unshared aliases. A
  specifier its package excludes, or whose path names nothing, is the analyzer's too: it is not
  published, and is bundled into its importer from the file the bundler's tsconfig gives. One under
  the name of a published mapping stays bare instead, since that name covers its subpaths, and
  `strictImports` fails the build on it.
- Letter case and separators are corrected by core, in an entry path and in what the analyzer answers, so
  on a case-insensitive disk `Libs/ui` and `libs/ui` are one library.
- In the mapping table a folder path stays a folder, so everything under it counts as part of the
  mapping.
- A mapping an external matches, its key or an entry point a wildcard expands to, is dropped
  with a warning and never published: externals win ([Externals](externals.md)). That happens
  before the walk and the overlap with `shared` read any name, so such a name gets only the
  externals warning.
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
  owns takes that entry's path, and is dropped silently when the path names nothing.
- A file the walk reaches by path from outside a mapping (a relative import, an unshared alias) keeps the
  name it is published under, by an import of that name or by the config. Without one it gets the first
  name that resolves to it, in the order of the keys and per key the shortest: `../dist/ui` publishes
  `@org/ui`, not `@org/ui/fesm2022/ui`. A name that is no barrel does not count, so such a file is bundled
  in or linked to its library ([Mapping imports](mapping-imports.md)).

## Why

- Monorepo libraries are not installed packages, so there is no `package.json` dependency to
  share. If the walk resolves a mapping to one file and the bundle builds another, the build
  still succeeds but a library is bundled into the app as well as shared, and runs twice at
  runtime. Resolving mapped specifiers from the object makes the walk and the bundles read one
  source.
- A built library (`./dist/ui`) often has no index file, only a `package.json`. A source
  index file goes first: the built file beside it can be older and lack an export.
- Core gives a CommonJS shared package named exports, but not a mapping: published, a named import of
  it fails the build. So a dual library is shared from its ES module, and a CommonJS-only one
  stays in the app.

## Rejected

- Selecting tsconfig `paths` keys by pattern, absent `sharedMappings` sharing every key (4.x): what
  a remote published changed with any edit to the build's tsconfig, and a pattern that matched
  nothing only warned.
- Checking the object against a tsconfig: the object is the source, and a key nothing imports does
  nothing.
- Merging the object into the aliases of the walk: TypeScript's precedence would let a longer
  unshared tsconfig key win over an object entry.
- Taking the name from `shared` before the walk, for every literal entry key: a key nothing
  imports is pruned, so neither copy would be published.
- Stopping the walk at shared names, so an overlap resolves to the built copy: more rules for a
  config mistake that one warning names.
- Asking the analyzer for the file: it answers where the types are. With `types` at the source and
  `main` at the build, a relative import of the folder gave a second copy.
- Trusting `type: "module"` or a condition for the format: a nested `{ "type": "commonjs" }` folder
  makes it wrong, and named imports are then missing.
- Leaving a CommonJS index file unshared: a library used through its default import works when shared.
- The resolver of shared packages: it stops at the first field, CommonJS included, so a UMD `browser`
  would hide an ES `module`.
- Advising a mapping `.skip()` in that warning: the walk follows an unshared alias to source anyway.

## Limits

- When a key gives a script the name of an asset (`@lib/theme.css` for `theme.css.ts`), importing it
  from outside the mapping fails the build, as that name is no barrel. List it in the mapping's
  `secondaries.exclude`.
- A library can be evaluated twice when a hand-written path differs from the bundler's tsconfig
  target, or when an unshared alias names a mapping's file
  ([Mapping imports](mapping-imports.md#limits)).
- A CommonJS index file, or a path to a CommonJS file, is published without its named exports, so
  importing one fails the build ([Published imports](published-imports.md)). Point the path at an ES module, or `.skip` the key.
- A library with only CommonJS in its `package.json` and no index file is bundled into each importer.
  So is one whose `.js` file has no `import` or `export`, or holds JSX that cannot be read as script.
- An ES module that only has `export * from` a CommonJS file loses those names too when it is shared.
- For a folder imported by its path, bundlers read `browser`, `module` and `main`, before any index file
  and without `exports`. Where that is another file than the published one, such an import is a second copy.
- The version is looked for from the published file upwards. A `package.json` that names a file outside
  its library (`../../dist/libs/ui/index.js`) does not give its own version; set the mapping's `version`.
- An object `browser` field is not read. A library that uses it to replace a file only Node can load may
  fail the build; `.skip` it.
- With a `*` key on a folder (`'@org/*': ['libs/*']`), the file a `package.json` names has two names,
  such as `@org/ui` and `@org/ui/src`. The build fails when both are published: by an import of each, or by
  `include` or `glob`, which lists files only. Import `@org/ui`, or exclude the other.
- A built library can keep the file of an entry point outside its folder, as `dist/ui/button` does with
  `dist/ui/fesm2022/ui-button.mjs`. Imported only by its path, it is published as
  `@org/ui/fesm2022/ui-button`, which nobody else shares. Import `@org/ui/button`.
- Only modules are shared, so beside a shared `@org/ui` an import of `@org/ui/style.css` fails the build.
  Import a stylesheet or JSON file by its path: it is bundled into each importer. Core loads no stylesheet
  in the page itself.
- Letter case is not corrected in or below a symlink, nor from the `*` of an entry path on. An import that
  misses its mapping by case only is bundled into the importer, with a warning.
- A library that is first built after watch mode started stays unshared until a restart.
- Of several tsconfig targets, `fromTsConfig` writes the first; TypeScript falls back to the next
  when the first does not resolve. Put the target to publish first.
- An alias of a built workspace library is walked as source; under `fromTsConfig(...)` it becomes a
  mapping and takes the name from `shared`. Remove the alias to share the installed copy.
- A published mapping takes the whole shared package, so a subpath no mapping names
  (`@org/sdk/internal` beside a `'@org/sdk'` key) is published by nothing. Map it too, for example
  with a `'@org/sdk/*'` paths key, and when only an installed package imports it, include it:
  `.patch(['@org/sdk/*'], { secondaries: { include: ['@org/sdk/internal'] } })`. A package's
  imports never reach a mapping.
- The overlap shows only after the walk, and the walk reads the installed copy of a library a
  mapping takes whenever anything reaches it (`include`, `prune: false`, or an installed package
  that imports it): what only that copy imports can be shared.

Enforced by: `src/lib/config/from-ts-config.spec.ts`,
`src/lib/config/resolve-mappings.spec.ts`, `src/lib/config/select-mappings.spec.ts`,
`src/lib/core/normalize-options.spec.ts`, `src/lib/config/validate-mappings.spec.ts`,
`src/lib/config/discovery/walk.spec.ts`,
`src/lib/config/expand-mappings.spec.ts`, `src/lib/config/match-mapping.spec.ts`,
`src/lib/config/discovery/published-mappings.spec.ts`,
`src/lib/config/discovery/walk-imports.spec.ts`, `src/lib/config/drop-mapped-shared.spec.ts`,
`src/lib/core/characterisation.spec.ts`, `src/lib/utils/module-file.spec.ts`,
`src/lib/core/linked-mappings.real-bundler.spec.ts`
Issues: core#102, core#135, core#149, core#163, core#347
History (4.x → 5.0): of two keys on one target the later one won → the build fails. Of two keys
that give one specifier the later one won → the file TypeScript resolves. A folder without an index
file was bundled into each importer → the ES module its `package.json` names is published. An alias of
an installed package was a mapping → it is none. A mapping an external
also matches was published → externals win. Only a `shared` key equal to a published mapping's name
was dropped → its entry points and package are too. What only an unreached, kept mapping imported
was inlined → every published entry seeds the walk.
A mapping or an import in the wrong case was left out or loaded twice → core corrects the case.
A file imported by its path got the name of its path, and only from the first key that covers it → the
name it is published under, else the shortest that resolves to it, from any key.
Related: [Workspace root](workspace-root.md), [Shared packages](shared-packages.md),
[Published imports](published-imports.md), [Mapping packages](mapping-packages.md),
[Mapping imports](mapping-imports.md)
