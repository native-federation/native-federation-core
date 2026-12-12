# Output files

[Docs](../README.md) › Architecture

## Rules

- Every bundle reports every file it wrote, chunks, source maps and assets included, on a rebuild
  too, and what each one is (see [Build adapter](build-adapter.md)). Adapters write them flat into
  one output directory.
- An unreported or missing output file fails the build: an entry point no reported output names,
  and a reported file not on disk directly in the output directory, checked after each bundle for
  every output it reported, assets included, and again before `remoteEntry.json` is written.
- That list is the single source for integrity hashes, import validation and adapter
  post-processing. It is exposed as `federationBuilder.outputFiles` and is never published.
- Before `remoteEntry.json` is written, core checks that the files it lists are still on disk, so
  a later bundle that deletes an earlier one's files is caught before anything is published.
- Adapters post-process from `outputFiles`, not from a glob or from `remoteEntry.json`.
- `importmap.json` maps every specifier `remoteEntry.json` publishes, one entry each: shared
  packages, shared mappings, and every chunk an exposed module or shared record lists. It is read
  from the published records, so the two files cannot disagree, and its keys follow record order.
  A host without the runtime loads an exposed module with this map alone. Each url starts with
  `./`, so it resolves against the map's own location and another host or remote can load the map
  from wherever it is served.
- A bundle returns the entry file of each specifier it built, per package. `remoteEntry.json`
  takes one record per package from the config, shared packages then mappings in config order,
  for each package with a built entry; a file the config does not list is never published.

## Why

- Core hashes, scans and publishes what the adapters write, and adapters post-process federation
  output (for example, copying it into locale folders). Each of these needs the same answer to
  "which files did this build produce?".
- Deriving that answer from `remoteEntry.json` misses files it does not name, and globbing the
  output directory picks up the application's own output too.

- No Native Federation package reads `importmap.json`; the runtime builds its own map from
  `remoteEntry.json`. Hosts that load an exposed bundle directly do read it, so a specifier missing
  there fails only for them.

## Rejected

- Listing the files in the published `chunks` maps of exposed modules and shared records: the
  runtime gives those maps meaning, and they hold only the scripts an owner reaches.
- A warning, not a failure, for a reported source map or stylesheet missing from the output folder
  (core#181): an adapter that reported files it never wrote went unnoticed.

## Limits

- A file an adapter does not report is neither hashed nor checked.

Enforced by: `src/lib/core/output/validate-output-files.spec.ts`,
`src/lib/core/output/write-federation-outputs.spec.ts`,
`src/lib/core/cache/federation-cache.spec.ts`
Issues: core#177, core#178, core#181, core#204, core#248
History: 4.x a reported file that `remoteEntry.json` does not name only warns when missing → 5.0
every reported file missing from the output folder fails the build
Related: [Build adapter](build-adapter.md), [Published imports](published-imports.md),
[Shared cache](shared-cache.md), [Chunks](chunks.md)
