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
| `preload`                        | A hint to load faster. Ignoring it is safe.                                                                                                           |
| `version` (top level)            | The version of your app, for information. `$version` is the format of this file.                                                                      |
| `element` (on an exposed module) | The custom element tag this module is meant for. Information for the host; the runtime does nothing with it.                                          |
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

One row per build; `exposed` is the build of all exposed modules. A row without `eager` or `other`
has nothing to list there, and `other` is only written with `integrity`.

- **To load faster:** preload `exposes[key]` with an exposed module, and `eager` with those of
  `packages` that set `preload`. Ignoring both is safe. A host that preloads another package itself
  gets no chunk hints for it.
- **To leave out hashes:** keeping every hash is always right. If the page takes none of a row's
  `packages` from this remote, it may leave out the hashes of their `entries` and of the row's
  `other`. Every other hash stays, `eager` included, since another build may use the same file. So
  does that of an entry an exposed module or a package in use also names: equal files can share a
  name. A package in no row counts as a row of its own, and a name missing from `shared` counts as
  in use.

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
   `module.exports` for a plain CommonJS package, otherwise the whole module;
3. replaces `process.env.NODE_ENV`, following the `dev` it passes to core;
4. asks `resolveMappingImport` about every relative import;
5. writes flat into `outdir`, and on every build reports all files it wrote and all files it read,
   config files included;
6. puts everything else that changes the output in `sharedCacheKey`, also a new version of the
   adapter.

The types in `build-adapter.contract.ts` have the details.

## Check it

A green build is no proof. Load the result in a browser once, with a CommonJS package such as
`react-dom` shared. Node is not enough: it has `process` and ignores `integrity`.
