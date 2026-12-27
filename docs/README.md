# Native Federation Core docs

Each page describes how one part of core works today: the rules it keeps, why, and the alternatives
that were rejected.

- A PR that changes a rule edits its page.
- A PR that replaces a design adds the old one to Rejected, in one or two sentences with the reason,
  if someone could propose it again.
- If a stable release had the old design, History gets one clause: what it did → what the next
  release does. Steps between prereleases, and how a PR went, stay in git.

Writing a remote or an adapter, or changing what `remoteEntry.json` means: open
[The contract](contract.md) first.

Open the page for the part of the build you are about to change. The [Glossary](glossary.md)
defines the terms the pages share.

| Page                                                           | Open when                                                                                |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **1. Configuration**                                           |                                                                                          |
| [Workspace root](architecture/workspace-root.md)               | resolving any path or loading a config                                                   |
| [Shared packages](architecture/shared-packages.md)             | changing what is shared, at which version, or what is pruned                             |
| [Package resolution](architecture/package-resolution.md)       | changing which file or install a package entry point resolves to, or reading `exports`   |
| [Shared mappings](architecture/shared-mappings.md)             | changing how `sharedMappings` are read, selected or pruned                               |
| [Mapping packages](architecture/mapping-packages.md)           | changing how mappings group into packages, or `.package()`                               |
| [Mapping imports](architecture/mapping-imports.md)             | a mapped library is evaluated twice, or before proposing a fix for deep imports          |
| **2. Bundling**                                                |                                                                                          |
| [Build adapter](architecture/build-adapter.md)                 | writing or changing an adapter, or what core expects of its output                       |
| [Externals](architecture/externals.md)                         | touching `externals` or anything that asks "is this external?"                           |
| [Chunks](architecture/chunks.md)                               | changing which bundle code lands in, code splitting, or chunk names                      |
| **3. Output**                                                  |                                                                                          |
| [Output files](architecture/output-files.md)                   | reading, hashing, listing or post-processing built files, or `nf-graph.json`             |
| [Published imports](architecture/published-imports.md)         | an unresolved-import message, `strictImports` or the barrel rule is involved             |
| **4. Across builds**                                           |                                                                                          |
| [Shared cache](architecture/shared-cache.md)                   | changing the shared cache key, layout or invalidation, or what a failed shared run keeps |
| [File watcher](architecture/file-watcher.md)                   | watch mode misses saves or never settles, or touching the watcher                        |
| **5. Packaging**                                               |                                                                                          |
| [Public API](architecture/public-api.md)                       | adding, removing or renaming an export                                                   |
| [TypeScript dependency](architecture/typescript-dependency.md) | changing the `typescript` range or using a newer TypeScript API                          |
