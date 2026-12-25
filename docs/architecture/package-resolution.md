# Package resolution

[Docs](../README.md) › Architecture

How core turns a shared package name and entry point (`rxjs`, `rxjs/operators`) into the file it
bundles. The result is a `PackageInfo` whose `entryPoint` the adapter bundles for the shared
package and the walk reads for transitive imports. Entry: `getPackageInfo` in
`src/lib/utils/package/package-info.ts` for a shared bundle and `findInstalledPackage` in
`src/lib/config/discovery/walk.ts` for the walk. Both end in `resolveInstalledPackageInfo`
in `src/lib/utils/package/entry-point-resolver.ts`.

Core follows Node's `exports` resolution ([Node: Package entry points][node-exports],
[Node: resolution algorithm][node-algo]) wherever it can, and differs on purpose in the places
listed under [Differences from Node](#differences-from-node).

## Rules

### Reading the package

- A shared package is looked up once, as Node would from the `package.json` that declares it:
  `findDepPackageJson` walks up through the `node_modules` folders from that file's real folder to the
  package's own `package.json`. `fromPackageJson` writes it as `packageJson`, the field that also
  places a package elsewhere; a key without one is looked up from the workspace root. The shared
  bundle, the version, the linked-dep checks and the cache key read that file; a package without one
  throws in normalize (D54). The walk picks the install it reads as
  [Which install the walk reads](#which-install-the-walk-reads)
  describes.
- `version` comes from the package root's `package.json`. Without one, the package still resolves
  and the walk opens it (D64); a shared package without one throws in normalize unless
  `requiredVersion: { version }` overrides it. A secondary entry point gets the same version as
  its package.
- The entry point is split into the package and a subpath: `rxjs` is `.`, `rxjs/operators` is
  `./operators`.

### Strategy chain

`resolvePackageInfo` tries these in order (`STRATEGIES`), and the first that returns a file wins:

1. The root `package.json` `exports`, as the rest of this page describes.
2. On a browser entry, a string `browser` field of the subpath's own `package.json`
   (`<package>/<subpath>/package.json`, the root's for `.`). The path as written, else with `.js`,
   `.mjs` or `.cjs` appended; when none of those files exists, the chain moves on.
3. The root `module`, for `.` only.
4. `module` of the subpath's own `package.json`.
5. `<subpath>/index.mjs`.
6. `main` of the subpath's own `package.json`.
7. `<subpath>/index.js`, then `<subpath>` itself when it ends in `.js`, `.mjs` or `.cjs`, then
   `<subpath>.js`, then `<subpath>.mjs`.

A strategy that finds nothing hands over to the next one. "Not exported" (see
[Not exported](#not-exported)) ends the chain: core never falls back to `module`, `main` or a
conventional file for an entry point the package blocks. Steps 2 to 7 exist for packages without
`exports`, or without a key for the subpath (see [Limits](#limits)), and read the fields a bundler
reads for the platform, `browser` before `module` before `main`. An object `browser` field, which
replaces files inside the package, is not read.

The result's `esm` flag is true under an `import`, `module` or es-year condition, for a `module`
field or an `index.mjs`, and otherwise follows the package's `"type"`.

### Exports sugar

- A string, an array, or an object without any key that starts with `.` is the entry of `.` (Node:
  [exports sugar][node-sugar], `isConditionalExportsMainSugar` in [`resolve.js`][node-sugar-impl]).
  Such a field has no key for any other subpath (see [Differences from Node](#differences-from-node)
  for what core does with one).

### Key matching

`resolveExportsEntry` in `src/lib/utils/package/exports-resolver.ts` picks the key, as Node's
`PACKAGE_IMPORTS_EXPORTS_RESOLVE` and `PATTERN_KEY_COMPARE` do ([spec][node-algo],
`packageExportsResolve` and `patternKeyCompare` in [`resolve.js`][node-per]):

- An exact key wins over any pattern, wherever it is listed.
- A pattern is a key with exactly one `*` ([Node: subpath patterns][node-patterns]). A key with two
  is not a pattern, so no subpath without a `*` matches it.
- Of the patterns that match, the one with the longest text before its `*` wins. A tie goes to the
  longer key. Two different keys that both match cannot tie on both.
- Text after the `*` is a suffix the subpath must end with (`./*.js` matches `./foo.js`, not
  `./foo`).
- The part the `*` matches is never empty: `./*` does not match `.`, and `./a/*` does not match
  `./a/`.
- Every `*` in the target, also in nested conditions and arrays, is replaced by that part
  (`replaceGlob`). `./*` → `./dist/*/*.js` maps `./x` to `./dist/x/x.js`.

### Target selection

`findOptimalExport` walks the matched value to one file:

- **String.** Valid when it starts with `./` and no later segment, split on `/` or `\`, is `.`, `..`
  or `node_modules` in any case. That is Node's rule (`invalidSegmentRegEx` and
  `resolvePackageTargetString` in [`resolve.js`][node-target-string]). An invalid string is not
  exported. Validity is read from the string alone.
- **Array.** The first element that resolves wins. An element is skipped when it is `null`, invalid,
  or a conditions object that resolves nothing or resolves to `null` or an invalid target. When no
  element resolves, the entry point is not exported (`resolvePackageTarget` in
  [`resolve.js`][node-target]; [spec][node-algo] `PACKAGE_TARGET_RESOLVE`).
- **`null`.** Not exported, at the subpath or under the condition that wins
  ([Node: subpath exports][node-subpath]).
- **Conditions object.** See [Conditions](#conditions). When no condition matches, nothing
  resolved, and the chain moves on to the `browser` field or `module`.
- **Any other value** (a number, a boolean) is invalid and not exported. Node rejects it too.

### Conditions

Core reads a conditions object as Node does ([Node: conditional exports][node-conditions],
`resolvePackageTarget` in [`resolve.js`][node-target]): it walks the keys in the order the package
lists them and takes the first that is in the platform's set (`PLATFORM_CONDITIONS` and `ES_YEAR`
in `src/lib/utils/package/exports-resolver.ts`):

| Platform  | Conditions                                         |
| --------- | -------------------------------------------------- |
| `browser` | `browser`, `import`, `module`, `default`, es-years |
| `node`    | `node`, `import`, `module`, `default`, es-years    |

- An es-year is a key matching `/^es(20\d\d|next)$/`: `es2015`, `es2020`, `esnext`, not `es5` or
  `esm`. rxjs 7 lists `es2015` before `default` (`dist/esm5`), so a browser entry takes `dist/esm`;
  on `node` its `node` key comes first and gives `dist/cjs`.
- A key outside the set is never taken: `types`, `require`, `react-native`, `worker`,
  `development`, `production`, `module-sync`, `esm`, `es5`.
- A condition whose value is a nested conditions object, or an array, is walked the same way. When
  it resolves nothing, the walk goes on with the next key. When it resolves to `null` or an
  invalid target, the entry point is not exported: `default: null` blocks it when no key before
  it matched.

### Platform

- The platform is `browser` or `node`, and picks the condition set
  ([Node: community conditions][node-community]). Only a browser entry reads the `browser`
  field.
- A build has one platform: the config's top-level `platform`, `browser` when the config sets
  none (`withNativeFederation` writes the default). A shared package, a pool or a custom entry
  sets none of its own; setting one throws, naming the top-level field.
- Every shared bundle resolves its packages with the config's platform (`planSharedBundles`
  copies it into each plan, `bundleSharedCore` passes it to `setup`). So does the walk
  (`addTransientDeps` in `src/lib/config/discovery/walk.ts`), for a key of `shared`, a secondary
  entry point and a transitive dependency alike, and so do the secondaries listing and the
  published-package check.
- Exposed and mapping bundles get no platform at `setup`, and their outputs are tagged `browser`
  (follow-ups/17).

### Which install the walk reads

`addTransientDeps` in `src/lib/config/discovery/walk.ts` scans the entry file of every
package the app imports, and of every package those import, so a shared package reached only
through another package is kept. `findInstalledPackage` picks the install it reads:

- The walk looks a specifier up in this order: externals (not read), a `custom` key (its
  `entryPoint`), the `package.json` normalize recorded for the specifier's package, then Node
  resolution.
- A specifier that is a key of `shared` is opened at the `package.json` normalize recorded for it,
  whoever imports it. That is the copy `bundleSharedCore` builds and every
  importer loads at runtime; a key that recorded none is not scanned. A secondary entry point that
  is not itself a key, such as a reached `rxjs/internal/x` under a wildcard export, opens at its
  package's recorded `package.json`, so a secondary of a package placed
  with `packageJson` resolves in its folder.
- Any other specifier is looked up from the directory of each workspace file or package that
  imports it first, walking up through each parent's `node_modules` as Node does
  ([Node: loading from node_modules folders][node-modules-lookup]; [spec][node-algo]
  `PACKAGE_RESOLVE` step 10; `packageResolve` in [`resolve.js`][node-package-resolve]). It is
  looked up from the workspace root only when the importer sees no install of it.
- The first install the importer sees decides. When its `exports` block the entry point, or it has
  no `version` or no entry file, the package is not scanned, and the workspace root's install is
  not read in its place. Node also stops at the first `node_modules/<name>` it finds.
- The importer's directory is the real path of the workspace file's folder, or of the folder that
  holds the package's `package.json`, with symlinks resolved. Under an isolated install a package's
  dependencies sit next to its real folder, not next to the symlink in the app's `node_modules`
  ([pnpm: symlinked node_modules structure][pnpm-symlinks]). Node resolves a module's imports from
  its real path too, unless `--preserve-symlinks` is set (`finalizeResolution` in
  [`resolve.js`][node-finalize-realpath]).
- The walk skips an entry file it has already scanned, compared by real path, not a package name it
  has seen. Two installs of one package, such as two versions that `a` and `b` each depend on, can
  import different things, and both are followed. The result is a set of package names.
- Each install is read with the platform [Platform](#platform) gives it.

### Not exported

- "Not exported" is the separate value `NOT_EXPORTED`, so `null` keeps meaning "try the next
  strategy".
- For a shared package, `getPackageInfo` warns
  `No meta data found for shared lib <name>: its package.json exports blocks this entry point`,
  then names the exclude that leaves the entry point out, `secondaries: { exclude: ['<subpath>'] }`
  on its package, or removing the package from shared; the entry point is not bundled. A package
  that is not found at all gets the first sentence without the reason, and the advice to skip it
  or move it into `devDependencies`.
- The scan skips a package in either case, without a warning.

### Examples

Checked by hand against Node 24.16 `packageExportsResolve`, not by CI, with the conditions
`browser`, `import`, `default` (browser) and `node`, `import`, `module-sync`, `default` (node).
"Fallback" means the chain moves on to `module`/`main`.

| `exports`                                                              | Subpath        | Core: browser / node | Node: browser / node |
| ---------------------------------------------------------------------- | -------------- | -------------------- | -------------------- |
| `"./main.js"`                                                          | `.`            | `main.js`            | same                 |
| `{ "./*": "./dist/*.js", "./internal/*": null }`                       | `./pub`        | `dist/pub.js`        | same                 |
| same                                                                   | `./internal/y` | not exported         | same                 |
| `{ "./a/*": "./x/*.js", "./a/*.js": "./y/*.js" }`                      | `./a/b.js`     | `y/b.js`             | same                 |
| `[null, "./ok.js"]`                                                    | `.`            | `ok.js`              | same                 |
| `{ "import": { "node": "./in.mjs", "browser": "./ib.mjs" } }`          | `.`            | `ib.mjs` / `in.mjs`  | same                 |
| `{ "import": { "node": "./in.mjs" }, "browser": "./b.js" }`            | `.`            | `b.js` / `in.mjs`    | same                 |
| `{ "browser": "./b.js", "default": null }`                             | `.`            | `b.js` / not exp.    | same                 |
| `{ "default": "./d.js", "import": "./e.mjs" }`                         | `.`            | `d.js`               | same                 |
| `{ "node": "./n.js", "browser": "./b.js", "default": "./d.js" }`       | `.`            | `b.js` / `n.js`      | same                 |
| `{ "react-native": "./rn.js", "browser": "./b.js", "node": "./n.js" }` | `.`            | `b.js` / `n.js`      | same                 |
| `{ "module-sync": "./s.mjs", "default": "./d.js" }`                    | `.`            | `d.js`               | `d.js` / `s.mjs`     |
| `{ "module": "./m.mjs", "default": "./d.js" }`                         | `.`            | `m.mjs`              | `d.js`               |
| `{ "es2015": "./e.js", "default": "./d.js" }`                          | `.`            | `e.js`               | `d.js`               |
| `{ "require": "./c.cjs" }`                                             | `.`            | fallback             | not exported         |
| `{ ".": "./m.js" }`                                                    | `./other`      | fallback             | not exported         |
| `{ "types": "./t.d.ts" }`                                              | `.`            | fallback             | not exported         |

### CommonJS packages

- Which exports a CommonJS package gets is rule 6 of [The contract](../contract.md)
  (`src/lib/utils/package/cjs-named-exports.ts`), except:
- Known wrong: a `default` that is an `__esModule` object with its own `default` is published as
  that inner one, unless the bundler gives the entry the whole module as `default`.
- Core looks for a `default` in Node. One that exists only there, or only in the browser as an
  `__esModule` object, can be published wrong.
- A package that is its own `default`, other than through a getter, counts as one that does not set
  `__esModule`.
- A package that throws when core loads it in Node has no named exports, and its `default` is what
  the bundler makes of it.

## Why

- The adapter bundles `entryPoint`, and the scan reads it. The app's own imports of the package are
  resolved by the bundler, which follows Node's algorithm. Where core reads `exports` differently,
  the shared bundle holds other code than the app imports, or a file the package does not export.
- The scan reads the copy of each package that runs: the shared bundle, built from the recorded
  `package.json`, for a key of `shared`, and the install Node would load for the importer for
  anything else. What that copy imports is kept, and only that.
- A `remoteEntry.json` is loaded by one runtime, so one platform per build. The scan reads the
  same file the bundle will, so it keeps the imports that file really has.
- The condition sets are the ones a bundler uses for an ES module import on that platform, so the
  shared bundle holds the file the app's own import of the package resolves to. A key the package
  lists first is the one its author prefers, `default` included. The es-years are there because
  Angular's build adds `es2015` and `es2020` for rxjs 7, whose `default` is an ES5 build.

## Rejected

- Taking the first key that matches, in the order the package lists them: a broad pattern listed
  before a narrower one, or `./*` before an exact key, points the entry point at another file than
  the bundler picks for the app's own import.
- Falling back to `module` or `main` for an entry point the package blocks: that file is one the
  package author kept private, and the app could not import it under that name either.
- A platform per shared package or custom entry, the top-level one only a default: one remote
  could mix browser and node bundles, which no runtime loads, and the per-package value only
  served that mistake (follow-ups/09). A browser-only package in a node remote is skipped, or
  built in a second build.
- Taking any condition key without regard to the platform: a browser bundle could hold the `node`
  build, and the scan would read imports the browser file does not have.
- An ESM key wherever it is listed, then `default`, then the first key that is not `types` or the
  other platform's (4.x): `default` listed before `import`, `browser` nested under `import` next to
  a `default`, or a `browser` key after `react-native` picked another file than the bundler, and a
  package with only `require` or a custom condition had that file shared.
- `development` or `production` in the set: one shared bundle serves both builds, and the set would
  follow a mode core does not know.
- Looking up every package from the workspace root only: under an isolated install a dependency of
  a dependency is not installed there, so its imports were never scanned, and a shared package
  only it imports was pruned while the bundle still imported it.
- Scanning the importer's own install of a shared package: that install never runs, because every
  importer loads the one shared bundle. Its imports would keep what the
  running copy does not import and prune what it does.
- Falling back to the workspace root's install when the importer's install blocks the entry point
  or has no entry file: the importer's install is still the one it loads. The root's install is
  other code, so scanning it in its place would keep imports the running code does not have.

## Limits

### Differences from Node

Each line is a place where core deliberately does not do what Node does.

- **Condition set.** Core's set is fixed per platform. It has `module` and the es-years, which Node
  does not read, and not `module-sync`, `require` or a custom condition, which Node or a bundler may
  activate. An adapter cannot add conditions until one asks. Source:
  [community conditions][node-community].
- **`browser` field.** A browser entry reads a string `browser` field before `module` and `main`,
  as a bundler does for the browser; Node reads neither `browser` nor `module`. That field often
  names a UMD or CommonJS build, whose names core reads by evaluating it in Node at build time
  (`synthesizeCjsNamedExportsEntry` in `src/lib/core/build/synthesize-cjs-exports.ts`). json5 and
  big.js are shared from their UMD build instead of their `.mjs`. joi's browser build throws in
  Node, so joi is shared with a default export only and `import { object } from 'joi'` fails. Pin
  the file with `.skip(['joi']).custom({ joi: { entryPoint, version } })`.
- **Unlisted subpath.** A subpath the `exports` map has no key for, a `types`-only object, or a
  conditions object that resolves nothing falls back to `module`, `main` or a conventional file;
  Node throws `ERR_PACKAGE_PATH_NOT_EXPORTED` ([spec][node-algo] `PACKAGE_EXPORTS_RESOLVE` step 4).
  Steps 2 to 7 of the chain read packages without `exports` too, and blocking the fallback would
  drop entry points that builds share today. Only the cases under
  [Target selection](#target-selection) block: a `null` target or an invalid one, also under the
  condition that wins, and an array where no element resolves.
- **No existence check.** Core never checks that the target file exists. Node does not either while
  resolving `exports`; it fails later, in `finalizeResolution` ([`resolve.js`][node-finalize]).
  In core a missing file fails when the adapter bundles it.
- **Backslashes.** A `\` in a valid target stays part of the file path: on POSIX `./a\b.js` names a
  file called `a\b.js`, where Node's URL parsing reads it as `a/b.js`. Core works with file paths,
  not URLs. A `\` still separates segments for the validity check, so `./a\..\..\x.js` is invalid,
  as in Node. Source: `invalidSegmentRegEx` in [`resolve.js`][node-target-string].
- **Percent-encoding.** Core does not decode targets, so `./%2e%2e/x.js` is a folder named `%2e%2e`
  inside the package, not `..`; Node rejects it as invalid. Undecoded, the path cannot leave the
  package, so the check has nothing to guard. Source: `invalidSegmentRegEx` in
  [`resolve.js`][node-target-string].
- **Malformed `exports`.** An object that mixes `.` keys with condition keys is read as a subpath
  map, and a numeric key matches no condition, so the chain falls back; Node throws
  `ERR_INVALID_PACKAGE_CONFIG` for both. The bundler reports such a package itself. Source:
  [spec][node-algo] `PACKAGE_EXPORTS_RESOLVE` step 1 and `isConditionalExportsMainSugar` in
  [`resolve.js`][node-sugar-impl] for mixed keys; `isArrayIndex` in `resolvePackageTarget`
  ([`resolve.js`][node-target]) for a numeric key.
- **Workspace-root fallback.** When the importer sees no install of a package that is not shared,
  the scan reads the one at the workspace root; Node looks only in the importer's own ancestors
  ([spec][node-algo] `PACKAGE_RESOLVE` step 10). A linked checkout outside the workspace can import
  a package it does not declare that the workspace installs, and the bundler, which resolves it
  through its own search paths, still finds it. For an importer inside the workspace the root is an
  ancestor, so the fallback reads nothing Node would not.
- **Shared packages ignore the importer.** A key of `shared` is read from its recorded
  `package.json`, also when the importer has its own install, which Node would load. In the browser
  every importer gets the one shared bundle through the import map, whoever imports it ([HTML:
  import maps][html-import-maps]), and `bundleSharedCore` builds that bundle from the same file.

### Other limits

- The folder that declares a package decides its install, not the files that import it: a library
  with another version in its own `node_modules` gets the shared one. The walk warns, once per
  package, when that version is not the published one and the importer is workspace code or a linked
  package; not for a package placed outside `node_modules`.

Enforced by: `src/lib/utils/package/exports-resolver.spec.ts`,
`src/lib/utils/package/entry-point-resolver.spec.ts`, `src/lib/utils/package/package-info.spec.ts`,
`src/lib/config/discovery/walk.spec.ts`, `src/lib/core/build/bundle-shared.spec.ts`,
`src/lib/config/resolve-shared.spec.ts`, `src/lib/core/characterisation.spec.ts` (D25, D43)
Issues: core#263, core#264
History: first matching key in listed order, no platform condition, `null` falling back to `main`
→ core#264 Node's key order and target rules, a condition per platform; every package the scan
follows looked up from the workspace root → core#265 looked up from its importer, a key of `shared`
from the workspace root, while the shared bundle read the folder of `fedOptions.packageJson` (D43)
→ 5.0 one `package.json` per shared package, recorded in normalize, read by both; an ESM condition first, then `default`, then the first other key, no
`browser` field → 5.0 conditions in the package's order against a set per platform with the
es-years, a string `browser` field on a browser entry → 5.0 a shared package looked up from the
folder of the `package.json` declaring it → 5.0 from the workspace root, one that is not installed
throws (D54) → 5.0 a platform per key, then per package, the top-level one a default → 5.0
one platform per build, the config's; a per-package one throws (D73) → 5.0 a shared package from
the folder declaring it again, an unshared one from each workspace file that imports it
Related: [Shared packages](shared-packages.md), [Published imports](published-imports.md)

[node-exports]: https://nodejs.org/api/packages.html#package-entry-points
[node-sugar]: https://nodejs.org/api/packages.html#exports-sugar
[node-subpath]: https://nodejs.org/api/packages.html#subpath-exports
[node-patterns]: https://nodejs.org/api/packages.html#subpath-patterns
[node-conditions]: https://nodejs.org/api/packages.html#conditional-exports
[node-community]: https://nodejs.org/api/packages.html#community-conditions-definitions
[node-algo]: https://nodejs.org/api/esm.html#resolution-algorithm-specification
[node-modules-lookup]: https://nodejs.org/api/modules.html#loading-from-node_modules-folders
[pnpm-symlinks]: https://pnpm.io/symlinked-node-modules-structure
[html-import-maps]: https://html.spec.whatwg.org/multipage/webappapis.html#import-maps
[node-finalize]: https://github.com/nodejs/node/blob/v24.16.0/lib/internal/modules/esm/resolve.js#L225
[node-finalize-realpath]: https://github.com/nodejs/node/blob/v24.16.0/lib/internal/modules/esm/resolve.js#L275-L288
[node-target-string]: https://github.com/nodejs/node/blob/v24.16.0/lib/internal/modules/esm/resolve.js#L357-L455
[node-target]: https://github.com/nodejs/node/blob/v24.16.0/lib/internal/modules/esm/resolve.js#L481-L547
[node-sugar-impl]: https://github.com/nodejs/node/blob/v24.16.0/lib/internal/modules/esm/resolve.js#L556-L577
[node-per]: https://github.com/nodejs/node/blob/v24.16.0/lib/internal/modules/esm/resolve.js#L588-L684
[node-package-resolve]: https://github.com/nodejs/node/blob/v24.16.0/lib/internal/modules/esm/resolve.js#L762-L786
