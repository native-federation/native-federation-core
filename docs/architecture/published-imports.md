# Published imports

[Docs](../README.md) › Architecture

## Rules

- Every bare import in the output resolves through the host's import map.
- A published mapping name fails the build, whatever `strictImports` says, when it is not a
  barrel (a dot in its last segment that is no file extension), has a `:`, or has an empty, `.`
  or `..` segment. One error lists every offender with the rule it breaks and says to rename the
  paths key or leave it out. Any other name is published as written, npm-style or not, `#`,
  spaces and case-only twins included.
- After `remoteEntry.json` is assembled, core reads every script the build wrote and checks each
  bare import against what `remoteEntry.json` declares and `externals`, and each relative import,
  resolved against its importer, against the files the build reported. A chunk import is
  relative by default; with `chunkFiles.relative: false` the names in `chunkImports`
  are declared too (see [Chunks](chunks.md)). Each finding is one of three kinds, and one rule
  decides whether it fails or warns in a builder's first build, or in each until one succeeds:
  - an unresolved bare import fails with `features.strictImports`, which is on by default, and
    warns with `strictImports: false`;
  - a relative import (static, dynamic or a re-export) that names no published file, once a
    `?…` or `#…` suffix is stripped, fails whatever `strictImports` says;
  - a script the check could not scan fails whatever `strictImports` says.
- An unresolved subpath of a shared package names why it is not published: the reason the walk
  recorded on `FederationCache.unpublished` (`excluded`, `unexported`, `unresolved`) with the
  first importer, else that nothing reached it, naming `secondaries.include` (see
  [Shared packages](shared-packages.md)).
- After the builder's first success every build only warns, a full build included, for every kind
  and whatever `strictImports` says, so the dev loop keeps running.
- A later build whose specifiers are the same as the previous build's only notes how many there
  are. A file that could not be scanned has no specifier and is reported on every build.
- The check reads the files in the output directory, so cached bundles are covered too, and it
  never passes a file it could not read.
- A rebuild reads again only the scripts whose mtime, ctime or size changed; what each file
  imports is remembered on the federation cache, what resolves is decided on every build. A
  stamp under two seconds old is not kept, since a second write within the same clock tick
  would leave it unchanged.
- What the check reads is also what `chunks` follows (see [Chunks](chunks.md)) and what the debug
  `graph` lists per file (see [Output files](output-files.md)), so a script it could not scan is not
  in there.

## Why

- The import map only has the exact keys `remoteEntry.json` declares, while a bundler keeps
  every subpath of a name in `bareImports` bare. A pruned or excluded entry point, or a deep import
  into a mapping, therefore builds fine and fails in the browser.
- The runtime builds the import map from `remoteEntry.json` alone, never from what the files
  import, so the build is the only place that can catch it, and a runtime "failed to resolve
  module specifier" becomes a build-time message.
- An import map does not resolve file-shaped specifiers reliably, hence barrels only. An import
  map keeps a name bare unless it parses as a URL or starts with `/`, `./` or `../`. A `:` or an
  empty, `.` or `..` segment is what can put a name there; core refuses them anywhere in the
  name, a safe superset that needs no URL parsing, and since a name that is no bare key fails in
  the browser, `strictImports` cannot turn it into a warning. Core never writes a raw name into a
  file name, and a mapping is never published to npm, so neither disk nor npm rules apply.
- An unresolved import fails by default because it fails in the browser as soon as the code that
  imports it runs. `strictImports: false` remains for an import that is resolved some other way,
  or a lazy import on a path that is never taken.
- An import added during a watch session only warns, and a restart reports it as an error. Failing
  would stop the dev loop on every half-written edit.
- A relative import that names no published file 404s in the browser, and nothing else sees it:
  the output check reads only reported names. It catches a rename in core or an adapter that
  missed an importer, and a chunk the adapter did not report, so a relative chunk import needs no
  check of its own. With `chunkFiles.relative: false` a bare import of a chunk the adapter did
  not report is an unresolved bare import, so it follows `strictImports`.
- A script the check cannot scan is the only way the chunk-map walk misses an edge, so passing it
  would publish maps that may be incomplete.
- Specifiers, not importers, are compared across rebuilds because chunks are named after their
  content, so an edit renames the importers.

## Rejected

- Reporting an unscannable file like any unresolved import, failing only with
  `features.strictImports` (4.x): it means the published maps may be wrong, which no config can
  make right.
- An unlisted-chunk finding for a bare import under the chunk import prefix (the 5.0
  pre-releases): chunk imports are relative now, and the dangling-import check covers a missing
  chunk.
- `strictImports` off by default (4.x): an entry point the bundler left bare but nothing publishes,
  such as an unpublished subpath of a shared package, built fine and failed in the browser.
- A strict rebuild that fails (4.x): watch mode stopped on an import the next restart would report
  anyway.
- A later full build that fails: every save after it was a full build that failed too, until the
  import was fixed.
- A warning for a mapping name npm would not publish (4.x): such a name works in an import map,
  and the warning only kept `build: 'package'`'s npm-style grouping sound.

## Limits

- Only ES module imports with a literal specifier are read; CommonJS `require` and computed URLs
  are not checked.
- The saving is for scripts a rebuild leaves untouched, mostly the shared bundles. An adapter
  that rewrites a file on every build gets a new stamp each time, even for the same bytes.
- On a filesystem without a real ctime (FAT), a copy that keeps the mtime and the size is not
  read again. A symlinked script is read on every build, since its stamp would be the link's.

Enforced by: `src/lib/core/output/validate-bare-imports.spec.ts`,
`src/lib/config/validate-mappings.spec.ts`, `src/lib/core/federation-builder-init.spec.ts`
Issues: core#30, core#168, core#172, core#186, core#300, vitejs/vite#21036
History: core#168 checked, warns; `features.strictImports` fails → 5.0 unlisted chunks and
unscannable files fail every full build → 5.0 a dangling relative import fails every full build →
5.0 `strictImports` on by default and for full builds only; every rebuild warns → 5.0 a full build
after the builder's first success warns too. An unpublished
subpath named `keepAll` → 5.0 the reason the walk recorded, or `secondaries.include`. Mapping
names: barrels only, a warning for a non-npm name → 5.0 one error for a non-barrel name or one a URL
does not keep bare, no npm rule. Chunk imports under a prefix → 5.0 relative; the unlisted-chunk
finding removed, and with `chunkFiles.relative: false` `chunkImports` declares the bare
chunk names
Related: [Externals](externals.md), [Shared packages](shared-packages.md),
[Shared mappings](shared-mappings.md), [Output files](output-files.md),
[Mapping imports](mapping-imports.md)
