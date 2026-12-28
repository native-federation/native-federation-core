# Published imports

[Docs](../README.md) › Architecture

## Rules

- Every bare import in the output resolves through the host's import map.
- A published mapping name fails the build, whatever `strictImports` says, when it is not a
  barrel (a dot in its last segment that is no file extension), has a `:`, or has an empty, `.`
  or `..` segment. One error lists every offender with the rule it breaks. Any other name is
  published as written, npm-style or not, `#`, spaces and case-only twins included.
- After `remoteEntry.json` is assembled, core reads every script the build wrote and checks each
  bare import against what `remoteEntry.json` declares (`shared` entries and `chunkImports`) and
  `externals`, and each relative import, resolved against its importer, against the files the build
  reported. In a builder's first build, or in each until one succeeds:
  - an unresolved bare import fails with `features.strictImports`, which is on by default, and
    warns with `strictImports: false`;
  - a relative import (static, dynamic or a re-export) that names no published file, once a
    `?…` or `#…` suffix is stripped, fails whatever `strictImports` says;
  - a script the check could not scan fails whatever `strictImports` says;
  - once those pass, a name that a script imports or re-exports from a `shared` entry whose file does
    not export it fails with `strictImports`, and warns with `strictImports: false`.
- After the builder's first success every build only warns, a full build included, for every kind
  and whatever `strictImports` says, so the dev loop keeps running. Imported names are not checked then.
- An unresolved subpath of a shared package names why it is not published: the reason the walk
  recorded on `FederationCache.unpublished` (`excluded`, `unexported`, `unresolved`) with the
  first importer, else that nothing reached it, naming `secondaries.include` (see
  [Shared packages](shared-packages.md)).
- A rebuild whose specifiers are the same as the previous build's only notes how many there
  are. A file that could not be scanned has no specifier and is reported on every build.
- The check reads the files in the output directory, so cached bundles are covered too, and it
  never passes a file it could not read.
- A rebuild reads again only the scripts whose mtime, ctime or size changed; what each file
  imports is remembered on the federation cache, what resolves is decided on every build. A
  stamp under two seconds old is not kept, since a second write within the same clock tick
  would leave it unchanged.
- What the check reads is also what `chunks` follows (see [Chunks](chunks.md)) and what
  `nf-graph.json` lists per file (see [Output files](output-files.md)).

## Why

- The import map only has the exact keys `remoteEntry.json` declares, while a bundler keeps
  every subpath of a name in `bareImports` bare. A pruned or excluded entry point, or a deep import
  into a mapping, therefore builds fine and fails in the browser as soon as the code that imports it
  runs.
- The runtime builds the import map from `remoteEntry.json` alone, never from what the files
  import, so the build is the only place that can catch it. `strictImports: false` remains for an
  import that is resolved some other way, or a lazy import on a path that is never taken.
- An import map does not resolve file-shaped specifiers reliably, hence barrels only. It keeps a
  name bare unless it parses as a URL or starts with `/`, `./` or `../`. A `:` or an empty, `.` or
  `..` segment is what can put a name there; core refuses them anywhere in the name, a safe superset
  that needs no URL parsing. Core never writes a raw name into a file name, and a mapping is never
  published to npm, so neither disk nor npm rules apply.
- An import added during a watch session only warns, and a restart reports it as an error. Failing
  would stop the dev loop on every half-written edit. A later full build only warns too: if it
  failed, every save after it would be a full build that fails as well, until the import is fixed.
- A relative import that names no published file 404s in the browser, and nothing else sees it:
  the output check reads only reported names. It catches a rename that missed an importer, and a
  chunk the adapter did not report. With `chunkFiles.relative: false` a bare import of such a chunk
  is an unresolved bare import, so it follows `strictImports`.
- A shared package stays a bare import, so no bundler compares the imported names with the file that
  is published, and one missing name keeps the importing file from loading. Types do not show it
  either when the published file is CommonJS or another version than the importer was written for.
- `chunks` is worked out from the imports the check reads, so passing a script it cannot scan could
  publish incomplete lists.
- Specifiers, not importers, are compared across rebuilds because chunks are named after their
  content, so an edit renames the importers.

## Rejected

- Letting `strictImports: false` turn an unscannable file into a warning (4.x): what is published may
  be wrong, which no config can make right.
- A warning for a mapping name npm would not publish (4.x): such a name works in an import map.
- Reading the names in the import scan: they would end up in `nf-graph.json` and in the state kept
  between builds, to save one extra read of the output on the first build.

## Limits

- The names of an entry that still holds `export * from '<package>'` are not checked, nor is a member
  read from a namespace import or an `import()`: a missing one is `undefined` there.
- A file with a missing name fails the build also when it is never loaded.

- Only ES module imports with a literal specifier are read; CommonJS `require` and computed URLs
  are not checked.
- The saving is for scripts a rebuild leaves untouched, mostly the shared bundles. An adapter
  that rewrites a file on every build gets a new stamp each time, even for the same bytes.
- On a filesystem without a real ctime (FAT), a copy that keeps the mtime and the size is not
  read again. A symlinked script is read on every build, since its stamp would be the link's.

Enforced by: `src/lib/core/output/validate-bare-imports.spec.ts`,
`src/lib/core/output/validate-imported-names.spec.ts`, `src/lib/core/real-bundler.spec.ts`,
`src/lib/config/validate-mappings.spec.ts`, `src/lib/core/federation-builder-init.spec.ts`
Issues: core#30, core#168, core#172, core#186, core#300, vitejs/vite#21036
History: 4.x `strictImports` off by default, and with it on a rebuild fails too → 5.0 on by default,
and only a builder's first successful build has to pass it
Related: [Externals](externals.md), [Shared packages](shared-packages.md),
[Shared mappings](shared-mappings.md), [Output files](output-files.md),
[Mapping imports](mapping-imports.md)
