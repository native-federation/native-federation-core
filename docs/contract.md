# The Native Federation contract

A micro frontend is **a folder of ES modules with a `remoteEntry.json`**. It doesn't matter which
framework or build tool made it: a runtime that follows this page can load it. You don't need this
package to make one.

## The files

1. Every script is an ES module that runs as it is where it is loaded, normally a browser: no
   `require`, no `module`, no `process`.
2. Every bare import (`react`) is listed in this file's `shared` entries or `chunkImports`, or is
   provided by the host.
3. A relative import points to a file in the folder. Serve the folder as a whole.
4. Import a shared package by its name, also inside your own code. A second copy in another file
   runs twice.
5. The file of a `singleton` package can replace any other remote's: it has all exports of the
   package under their real names, and `version` is the version of that code.
6. For a CommonJS package, `default` is `module.exports`. If the package sets `__esModule`, it is
   the package's own `default` instead, or `undefined` if there is none. Every key that is a valid
   name is a named export too, `__esModule` included.

## `remoteEntry.json`

```json
{
  "$version": "v5",
  "name": "mfe1",
  "exposes": [{ "key": "./cart", "outFileName": "cart.js" }],
  "shared": [
    {
      "packageName": "react",
      "version": "19.1.0",
      "requiredVersion": "^19.0.0",
      "singleton": true,
      "strictVersion": true,
      "entries": { "react": "react.js", "react/jsx-runtime": "react-jsx-runtime.js" }
    }
  ]
}
```

Always write these fields; `exposes` and `shared` may be empty. File names are relative to the
folder of `remoteEntry.json`, without `./` or `../`. Read them from here, never build them.

| Field                            | Meaning                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                           | Unique on the page. A host loads a module by `name` and `key`.                                                                                        |
| `shared`                         | One record per package. `entries` lists every import name you publish, exactly.                                                                       |
| `version`, `requiredVersion`     | The version of these files, and the range you accept.                                                                                                 |
| `singleton`                      | `true`: remotes share one copy, yours or another's. `false`: you keep your own.                                                                       |
| `strictVersion`                  | `true`: you keep your own copy when the shared one is outside your range. `false`: you take it anyway.                                                |
| `shareScope`                     | Share only with records that have the same scope.                                                                                                     |
| `pool`                           | Packages with the same label must come from the same build.                                                                                           |
| `chunkImports`                   | Bare chunk name to file, for this remote only.                                                                                                        |
| `integrity`                      | File name to hash.                                                                                                                                    |
| `chunks`                         | What was built together, see below.                                                                                                                   |
| `preload`                        | `true`, on a `shared` record: a hint to load the package early. Ignoring it is safe.                                                                  |
| `dev`                            | `true`, on a `shared` record of a dev build. With `devtools.preferDevBuilds`, the orchestrator picks it over another remote's copy of that version.   |
| `version` (top level)            | The version of your app, for information. `$version` is the format of this file.                                                                      |
| `element` (on an exposed module) | The custom element tag this module is meant for. Information for the host; the runtime does nothing with it.                                          |
| `importGraph`                    | A file in this folder, such as `nf-graph.json`: who imports what, and what was built together. Only for devtools, and it may be missing.              |
| `buildNotificationsEndpoint`     | Development only. A server-sent events address, relative to this folder. A message `{"type":"federation-rebuild-complete"}` tells the page to reload. |

The fields from `shareScope` down are optional. A runtime ignores a field it doesn't know, and
refuses a `$version` it doesn't know.

### `chunks`

```json
"chunks": {
  "ui-3f2a9c01": { "packages": ["p", "q"], "eager": ["chunk-A.js"], "other": ["chunk-B.js"] },
  "exposed": { "exposes": { "./cart": ["chunk-C.js"] } }
}
```

At most one row per build, under a name you choose. `exposed` is the build of all exposed modules.

- `packages`: every package that build made. With `integrity`, a build of several packages always has
  a row.
- `eager`: the chunks to preload with those of `packages` that have `preload`, also the chunks those
  chunks import.
- `exposes`: the same for each exposed module, by `key`.
- `other`: only with `integrity`, the build's remaining scripts, not in `entries` or `eager`, such as
  lazy chunks and workers. A file that two builds write is in no `other`.

**To load faster**, preload what `exposes` and `eager` list for what the page takes from this remote.
Ignoring both is safe. A host that preloads a package without `preload` gets no chunk hints for it.

**To leave out hashes**: keeping every hash is always right. If the page takes none of a row's
`packages` from this remote, the row is not in use, and you may leave out the hashes of its `other`
and of the `entries` of its packages. Keep every other hash, and always that of a file that an exposed
module, any `eager` or `exposes` list, or the `entries` of a row in use names: two builds can write
one file.

- A package in no row counts as a row of its own.
- A row without `packages`, or whose `packages` hold a name that is not in `shared`, always counts as
  in use.

### `buildNotificationsEndpoint`

Every message is JSON with a `type`. Ignore a type you don't know.

| `type`                         | Meaning                                         |
| ------------------------------ | ----------------------------------------------- |
| `federation-rebuild-complete`  | A rebuild wrote new files: reload the page.     |
| `federation-rebuild-error`     | A rebuild failed. Don't reload.                 |
| `federation-rebuild-cancelled` | A newer change stopped a rebuild. Don't reload. |

## What a runtime does

It reads the `remoteEntry.json` of every remote, chooses which copy of each shared package to use,
and makes the names resolve, for example with an import map. None of your code runs until the host
loads an exposed module. What that module exports is between you and the host: there is no `mount`
or `bootstrap`.

## If you write an adapter for this package

Core chooses what to share, names the files and writes `remoteEntry.json`. Your adapter runs the
bundler, and:

1. leaves every name in `bareImports` a bare import, subpaths included (`matchesName`). It drops a
   slash at the end before matching: `require('buffer/')` asks for `buffer`;
2. turns a `require()` of such a name into an import that gives back what `require()` would:
   `module.exports` for a plain CommonJS package, otherwise the whole module.
   `toRequireResultSource` (`./internal`) is the source of a function that does this, given the
   namespace. A package is plain CommonJS to it when `default` has every other export as a key of its
   own. An export that is undefined may be missing there, as long as another one is not. Its limit:
   `module.exports = 'text'` and an ES module with only `export default 'text'` look the same, so an
   ES module that passes this test gives its `default`;
3. replaces `process.env.NODE_ENV`, following the `dev` it passes to core;
4. asks `resolveMappingImport` about every relative import, `import()` included, with the file the
   bundler resolves it to. It does not ask when the bundler finds no file, leaves the import
   external, or loads the file as something other than a module (`./code.ts?raw`);
5. writes flat into `outdir`, which core creates, and on every build reports all files it wrote and
   all files it read, config files included;
6. puts everything else that changes the output in `sharedCacheKey`, also a new version of the
   adapter.

Pass `init` an `analyzer`: `typescriptAnalyzer({ tsConfig })` from
`@softarc/native-federation-typescript-analyzer`, with the tsconfig your build compiles with. It
reads that tsconfig, the imports and the exports; core has none of its own. A patch of core never
changes what it expects of an analyzer. A minor may, so pin both with `~`, a prerelease to its
exact version, and update them in one release.

Call `close()` on the builder when you are done, also after a single build: it releases everything
`init` opened.

The types in `build-adapter.contract.ts` have the details.

## Check it

A green build is no proof. Load the result in a browser once, with a CommonJS package such as
`react-dom` shared. Node is not enough: it has `process` and ignores `integrity`.
