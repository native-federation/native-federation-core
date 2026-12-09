# Glossary

[Docs](README.md)

- **External**: a name core does not resolve, because the host or another micro frontend provides
  it at runtime: the config's `externals` plus the adapter's `NFBuildAdapter.externals`. The
  bundler leaves it bare, core never builds or publishes it, and the walk stops at it. See
  [Externals](architecture/externals.md).
- **Dependency**: a name core resolves, builds and publishes. Either a shared package or a shared
  mapping. The bundler leaves it bare too, since the import map resolves it. Not package.json's
  `dependencies`: a mapping is a dependency too, and an installed package is one only when shared.
  - **Shared package**: an installed package under `shared`, built in a shared bundle. See
    [Shared packages](architecture/shared-packages.md).
  - **Shared mapping**: a workspace library `sharedMappings` lists by specifier and path, often
    written from a tsconfig's `paths` by `fromTsConfig`. See
    [Shared mappings](architecture/shared-mappings.md).
- **Chunk import**: a bare import under `chunkNames.importPrefix` (`@nf-internal` by default) that
  core writes for a split-out chunk. Only an owner's chunk map resolves it; no external covers it.
  See [Chunks](architecture/chunks.md).
- **Starting file**: a file the walk starts from: each module in `exposes` and each file in the
  adapter's `entryPoints`.
- **The walk**: the import scan from the starting files over value imports, into workspace files and
  installed packages, but never into an external. What it reaches is used; with
  `ignoreUnusedDeps` (the default) the dependencies it does not reach are pruned.
- **Bare import**: an import specifier that is neither relative nor absolute nor a URL, such as
  `rxjs` or `@org/ui`. In the browser only the import map resolves it.
- **`bareImports`**: the list of names and patterns the bundler leaves bare: every dependency plus
  every external (`getBareImports`, `fb.bareImports`, `NFBundleOptions.bareImports`), read with
  `matchesName`. Per bundle, a package's own bundle drops that package, and a browser shared
  bundle adds the Node built-ins unless unused dependencies are pruned. Chunk imports are bare
  imports in the output but never in the list.
- **Published**: listed in `remoteEntry.json`, so the runtime adds it to the import map. Every bare
  import in the output must be published, be an external or be a listed chunk import. See
  [Published imports](architecture/published-imports.md).
