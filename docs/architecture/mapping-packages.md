# Mapping packages

[Docs](../README.md) › Architecture

## Rules

- Only a `mappingsFromWorkspace().package(prefix, cfg)` declaration groups mappings into a
  package, with one config and one version: every mapping at or under the prefix belongs to it,
  and the longest prefix wins.
- Every other mapping is a package of its own, with its own config, version and record, published
  under its own import name whatever that name looks like: npm-style or not, it fails the build
  only when it is not a barrel or a URL would not keep it a bare key (see
  [Published imports](published-imports.md)).
- A declaration is identity only: it does not change how or where the mappings are bundled.
- `build: 'package'` builds a mapping package in a bundle of its own, named after the package. An
  undeclared mapping is a package of its own, so for it `'package'` bundles like `'separate'`;
  core never groups bundles by an npm-style name.
- A mapping record is an ordinary shared record, with `entries`, its own `chunks` and, when the
  config sets it, `preload` (see [Chunks](chunks.md)).
- A declared package cannot set `build`, so it is built in one bundle and publishes one record.
- Packages that hold shared state and depend on each other are coupled explicitly with `pool`;
  core never infers coupling.
- The normalized `sharedMappings` holds one record per package, the config once and the entries as
  specifier -> file, which is the shape of the package's dense record in `remoteEntry.json`. A
  declared package also carries `declared: true`, which is never published.
- Every mapping package has a version, resolved once in normalize: its explicit `version` (or
  `requiredVersion: { version }`), else the first `package.json` with a `version` from its source
  entry's file up to the workspace root. The source entry is the one named like the package, else
  the first listed. A package with neither fails the build, naming it and
  `.patch(['<package>'], { version })`. `strictVersion: false` only relaxes the runtime check; it
  is no way around a version. A record only reads the version.
- A declared package has one config by construction, and its libraries publish the source entry's
  version without a warning, whatever their own `package.json` files say (see
  [Shared packages](shared-packages.md)). Set a `version` in `.package()` when they differ.

## Why

- A package is published as one unit (see [Shared packages](shared-packages.md)). For shared
  packages from npm the package is obvious; for mappings it is not. Inferred from an npm-style
  name, it can group independent libraries whose names mark domains rather than packages, or
  split one library that the tsconfig lists as several exact keys. Either way a library ends up
  with two configs or versions, with no error. Only the user knows which libraries form one
  package, so only a declaration groups them.
- A declared package is one package by the user's word, so its libraries publish one version, like
  the entry points of an npm package.
- A record without a version cannot be negotiated by the runtime, and `mappingVersion: false`
  published one silently. Resolving the version in normalize gives every entry of a package the
  same one and fails before anything is built.

## Rejected

- Grouping undeclared mappings under their npm-style name (`@scope/name`, 4.x): independent
  libraries such as `@org/ui/table` and `@org/ui/button` published one `@org/ui` record when they
  agreed, and two `@org/ui` records at different versions when they did not, which a host reads as
  one package with a version conflict.
- `features.mappingVersion` (4.x): off, it published `version: ''`, and a library with no version up
  to the root did the same with the flag on. It throws now; the fix is a version.
- Reading the version per entry while writing each record (4.x): every rebuild read the disk
  again, and a missing version showed only as an empty record.
- `build: 'package'` bundling undeclared mappings under their npm-style name (4.x): one bundle
  held libraries that published separate records, and it needed the npm naming warning to keep
  the name meaningful.
- Failing the build when the libraries of a declared package read different versions (core#215):
  the user declared them one package, so it has one version.
- tsconfig `paths` keys as package identity: tools that write one exact key per entry point would
  split one library into packages served from different remotes.

## Limits

- Declarations belong in one module that every remote's config imports. Remotes that declare the
  same library differently publish it differently, and core cannot detect that.
- The version is read once per normalize, so in watch mode a library `package.json` version edit
  shows only after a restart.

Enforced by: `src/lib/config/mapping-utils.spec.ts` (`resolveMappingPackages`),
`src/lib/config/mapping-version.spec.ts`,
`src/lib/core/output/densify-externals.spec.ts`,
`src/lib/core/build/mapping-bundle-plan.spec.ts`,
`src/lib/core/build/bundle-exposed-and-mappings.spec.ts`
Issues: core#198, core#213, core#214, core#215
History: core#206 per-mapping package field (closed) → core#208 `build: 'paths'` (4.9.0-next.1 only)
→ core#214 `.package(prefix, cfg)` → core#215 identity only, no own bundle → 5.0 only a
declaration groups mappings; a declared package publishes one version instead of failing the build
→ 5.0 `build: 'package'` bundles by the mapping package, not the npm-style name → 5.0 every
mapping package has a version, resolved in normalize; `features.mappingVersion` throws
Related: [Shared packages](shared-packages.md), [Shared mappings](shared-mappings.md),
[Chunks](chunks.md)
