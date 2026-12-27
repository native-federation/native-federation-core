# Glossary

[Docs](README.md)

- **External**: a name core does not resolve, because the host or another micro frontend provides
  it at runtime: the config's `externals` plus the adapter's `NFBuildAdapter.externals`. The
  bundler leaves it bare, core never builds or publishes it, and the walk stops at it. See
  [Externals](architecture/externals.md).
- **Dependency**: a name core resolves, builds and publishes. Either a shared package or a shared
  mapping. The bundler leaves it bare too, since the import map resolves it. Not package.json's
  `dependencies`: a mapping is a dependency too, and an installed package is one only when shared.
  A shared package's config is a `DependencyConfig`, a custom entry's a `CustomDependencyConfig`,
  a mapping package's a `MappingPackageConfig`.
  - **Shared package**: an installed package under `shared`, built in a shared bundle. See
    [Shared packages](architecture/shared-packages.md).
  - **Shared mapping**: a workspace library `sharedMappings` lists by specifier and path, often
    written from a tsconfig's `paths` by `fromTsConfig`. See
    [Shared mappings](architecture/shared-mappings.md).
- **Mapping package**: a literal key of `sharedMappings.packages`, or one specifier a `*` key
  yields: the shared mappings it lists, with one config, one version and one bundle. See
  [Mapping packages](architecture/mapping-packages.md).
- **Declared / normalized config**: the config as `withNativeFederation` returns it, its builders
  not yet called (`DeclaredFederationConfig`), and after normalize has read, selected and pruned it
  (`NormalizedFederationConfig`, `fb.config`). Both are core's derived views on `./internal`, not
  frozen within 5.x. See [Public API](architecture/public-api.md).
- **Chunk import**: an import of a split-out chunk, relative as the bundler wrote it
  (`./chunk-x.js`), or the chunk's bare file stem (`chunk-x`) with `chunkFiles.relative: false`.
  `chunkImports` in `remoteEntry.json` maps the bare names; `chunks` lists by bundle
  which chunks to preload and which scripts were built together. See [Chunks](architecture/chunks.md).
- **Island**: a mapping bundle, of one or several mapping packages, or the exposed bundle: the unit
  a watch rebuild builds. It builds only the islands a change reaches. See
  [File watcher](architecture/file-watcher.md).
- **Mapping import**: a relative import into a mapping's folder from outside it. Core's resolver
  rewrites it to the mapping's specifier or declines, and the bundler inlines the file. See
  [Mapping imports](architecture/mapping-imports.md).
- **Decision**: the resolver's answer to one mapping import, rewrite or decline, recorded per
  island by importer and imported file, and re-asked at the start of every watch rebuild. See
  [File watcher](architecture/file-watcher.md).
- **Starting file**: a file the walk starts from: each module in `exposes`, each file in the
  adapter's `entryPoints`, and each entry published unreached (an `include`, a custom
  `prune: false`).
- **The walk**: the import scan from the starting files over value imports, into workspace files and
  installed packages, but never into an external. What it reaches is used; the dependencies it
  does not reach are pruned.
- **Bare import**: an import specifier that is neither relative nor absolute nor a URL, such as
  `rxjs` or `@org/ui`. In the browser only the import map resolves it.
- **`bareImports`**: the list of names and patterns the bundler leaves bare: every dependency plus
  every external (`fb.bareImports`, `NFBundleOptions.bareImports`), read with `matchesName`. Per
  bundle, a package's own bundle drops that package. Chunk imports are never in the list.
- **Published**: listed in `remoteEntry.json`, so the runtime adds it to the import map. Every bare
  import in the output must be published, be an external or be a bare chunk name in `chunkImports`. See
  [Published imports](architecture/published-imports.md).
