// Planned changes to what core shares and publishes, each named by an id and today's behaviour
// (`was`). The PR that makes a change updates the rows it touches and cites the id; any other change
// to a characterisation snapshot is a bug. A diff that moves many snapshots in one way (D12's bundle
// names) keeps them as snapshots and lists them in `rows`. Prunes less is fine when cited, prunes
// more never is, but for D33, D35, D39, D41, D50, D52 and D59.
// Code sites are named by file and symbol, which survive line drift.
export interface IntendedDiff {
  was: string;
  rows?: readonly string[];
}

export const INTENDED_DIFFS = {
  D1: {
    was: "'tslib/' never matches (default-skip-list.ts DEFAULT_SKIP_LIST); tslib is shareable",
    rows: ['C4'],
  },
  D2: {
    was: 'a raw literal (a hand-written key, an `.override` or a base cfg) defaults singleton/strictVersion to false (with-native-federation.ts normalizeShared)',
  },
  D3: {
    was: 'missing `shared` shares every dependency, and one that selects nothing is silent (with-native-federation.ts normalizeShared, fromPackageJson fallback); missing `sharedMappings` every mapping',
  },
  D4: {
    was: 'adapter `entryPoints` scanned only without exposes (get-used-dependencies.ts getUsedDependenciesFactoryCore)',
  },
  D5: {
    was: 'an override is shared whatever a later `.skip` or `.only` says (share-utils.ts shareAllCore); a `.skip` before it never removed it, and still does not',
  },
  D6: {
    was: "a patch on an overridden key is ignored, whatever the call order (share-utils.ts applyPatches; a2 applies calls in order); patches merge shallow (the deep merge of `secondaries` is (b)'s)",
  },
  D7: {
    was: 'secondaries of a package without `exports` crawled by readDir (secondaries.ts _findSecondaries)',
  },
  D8: {
    was: 'Node built-ins external only with `ignoreUnusedDeps: false` (default-external-list.ts sharedBundleExternals)',
    rows: ['R8'],
  },
  D9: {
    was: 'externals are the post-prune keys (get-externals.ts getExternals)',
  },
  D10: {
    was: 'a declared key missing from package.json throws at config time (version-lookup.ts lookupVersion)',
    rows: ['R7'],
  },
  D11: {
    was: '`{ range }` applies to the declared range (share-utils.ts shareAllCore and shareCore, publishedRequiredVersion); protocol values already fall back to the installed version. Done as D60',
    rows: ['C7'],
  },
  D12: {
    was: "`build` default `'default'`: every shared package without `build` in one `<platform>-shared` bundle, every mapping without `build` in `mapping-bundle` (shared-bundle-plan.ts splitShared, mapping-bundle-plan.ts bundleNameFor)",
    rows: [
      'C1',
      'R1',
      'R2',
      'R3',
      'R4',
      'R5',
      'R9',
      'I1',
      'I2',
      'C2',
      'C5',
      'C6',
      'C7',
      'C9',
      'C10',
      'E1',
      'E2',
      'E3',
      'E4',
      'E5',
      'E6',
      'E8',
      'E9',
    ],
  },
  D13: {
    was: '`DEFAULT_SKIP_LIST` and RegExp/function skip entries each drop matching keys (default-skip-list.ts)',
    rows: ['C4'],
  },
  D14: {
    was: 'mapping config: the first matching pattern wins, so of two `.patch` calls of one name the first applies (mapping-utils.ts resolveMappingConfig); the longest declared `.package` prefix is the package whatever the call order, and its config outranks every pattern (mapping-utils.ts declaredPackageOf)',
  },
  // Dropped by S05-1: an exact string stays an exact range; only `requiredVersion: { version }` pins.
  D15: {
    was: "an exact `requiredVersion: '17.3.5'` is the required range as written; the record `version` is the installed one",
  },
  D16: {
    was: 'a written range is published whether or not the installed version satisfies it',
  },
  D17: {
    was: 'mapping `requiredVersion` is `~` on the library version, unfloored (mapping-record.ts mappingRequiredVersion)',
    rows: ['C1'],
  },
  D19: {
    was: "`features.mappingVersion` sets a mapping's `strictVersion` (mapping-utils.ts normalizeMappingConfig); a library with no `package.json` version up to the root published `version: ''`, `requiredVersion: ''`, and a mapping with `requiredVersion: 'auto'` published the literal `\"auto\"` (mapping-record.ts mappingRecord, mappingRequiredVersion)",
  },
  D20: {
    was: 'two alias-file lookup orders, cwd first (project-paths.ts findMappingsTsConfigCore, findRootTsConfigCore; core#156); a relative `tsConfig` is also tried against cwd; a missing `tsConfig` warns and falls back; no `package.json` above either base throws',
  },
  D21: {
    was: '`includeSecondaries: false` keeps secondaries out of `shared`, and so does a wildcard export without `resolveGlob` (secondaries.ts readConfiguredSecondaries); an imported one is bundled into its importer',
    rows: ['C3'],
  },
  D22: {
    was: "a non-npm mapping name warns, whatever `strictImports` says; a name with a ':' or an empty, '.' or '..' segment was published, and only a non-barrel name failed, warning once per offender and listing five (validate-mappings.ts assertBarrelMappings, warnNonNpmMappingNames)",
  },
  D23: {
    was: 'a user `version` on a shared package is a fallback behind the installed version (share-utils.ts shareCore, shared-record.ts sharedPackageInfos); with `requiredVersion` set, that stays the range. v5: it throws, naming `requiredVersion`',
  },
  D24: {
    was: "a hand-written subpath key of a `dependencies` package (`'rxjs/operators'`, `share({ '@angular/common/http' })`) is shared as its own entry",
  },
  D25: {
    was: "conditions: an ESM key (`import`, `module`, `module-sync`, `esm`, `es20xx`), else `default`, else the first key that is neither `types` nor the other platform's condition (exports-resolver.ts findOptimalExport); the `browser` field is never read (entry-point-resolver.ts STRATEGIES)",
    rows: ['E7'],
  },
  D26: {
    was: 'a hand-written `requiredVersion` is published as written: a string literally (`"auto"`, protocol values), the object form as `"auto"`, and `version` stays unset; an installed package.json without a version only warns at the record (resolve-shared.ts readPackages, normalizeShared). A fromPackageJson `"auto"` overwrote a written `version` with the floor of the declared range, and a `.patch`/`.override` string `requiredVersion` was published as written (protocol values too) and left `version` unset (share-utils.ts withVersions)',
  },
  D27: {
    was: 'several `shareAll`/`fromPackageJson(...).get()` spreads in one `shared` union, the last spread winning per key',
  },
  D28: {
    was: 'entries of one package with different metadata split silently into records sharing a `packageName` (densify-externals.ts densifyExternals)',
  },
  D29: {
    was: 'preload without `features.denseChunking` warns that the runtime preloads only entry files (with-native-federation.ts warnPreloadWithoutDenseChunking)',
    rows: ['C8'],
  },
  D30: {
    was: 'preload in the combined shared bundle or a pool warns that every chunk of the bundle preloads (with-native-federation.ts warnPreloadInSharedBundle)',
    rows: ['C8'],
  },
  D31: {
    was: "a barrel with `export * from '<package>'` is rewritten from the package's .d.ts (mapping-imports.ts createAnalysisSession)",
  },
  D32: {
    was: "the workspace scan drops require() and the imports the compiler injects (tslib, <jsxImportSource>/jsx-runtime), and resolves through each entry's nearest tsconfig.json (sheriff)",
  },
  D33: {
    was: "an asset specifier in a package file (`import 'pkg/x.css'`) marks a package shared with includeSecondaries: { keepAll: true } used (get-external-imports.ts getExternalImportsCore, remove-unused-deps.ts removeUnusedDeps)",
  },
  D34: {
    was: "mapping selection matched tsconfig keys by pattern: `.only(['@org/*'])` selected the exact keys under it, a name a `*` key yields (`.only(['@org/ui/table'])` over `'@org/ui/*'`) selected nothing with a warning, and a name inside a declared `.package` was accepted (mapping-utils.ts mappingsFromWorkspace, mapped-paths.ts mapAliases)",
  },
  D35: {
    was: "an entry under a wildcard key was kept unreached only with `includeSecondaries: { keepAll, resolveGlob }`, and `keepAll` without `resolveGlob` warned and pruned it; a glob candidate another key owns kept the glob's file (remove-unused-deps.ts keptMappings, expand-mappings.ts expandOrDropWildcards)",
  },
  D36: {
    was: "`build: 'package'` bundled an ungrouped mapping under the npm-style name its specifier implies, so `@org/ui/a` and `@org/ui/b` shared one bundle (mapping-bundle-plan.ts bundleNameFor)",
  },
  D37: {
    was: 'two alias keys on one target: the later key won and the earlier was never shared (mapped-paths.ts mapAliases)',
  },
  D38: {
    was: '`preload` on a mapping was dropped silently (mapping-utils.ts normalizeMappingConfig, mapping-record.ts mappingRecord)',
  },
  D39: {
    was: 'type edges are followed and mark packages and mappings used (walk-imports.ts walkImports, packagesOf; get-used-dependencies.ts resolveUsedMappings)',
  },
  D40: {
    was: 'one specifier from two alias keys: the later key won, whatever TypeScript resolves (expand-mappings.ts expandOrDropWildcards, remove-unused-deps.ts keptMappings, get-used-dependencies.ts resolveUsedMappings)',
  },
  D41: {
    was: 'the walk descends into externals, installed or aliased into the workspace, so what only an external imports is shared (get-used-dependencies.ts addTransientDeps, getUsedDependenciesFactoryCore); a name both declared in shared or sharedMappings and external is built and published (normalize-options.ts normalizeFederationOptionsCore)',
  },
  D42: {
    was: "the shared config messages say 'Shared external(s)' (with-native-federation.ts normalizeShared, warnIgnoredChunks)",
  },
  D43: {
    was: "a declared package's version and entry were read from the adapter's `packageJson` folder, while the walk opened the install the workspace root sees (bundle-shared.ts, get-used-dependencies.ts findInstalledPackage); each package now has one package.json, resolved in normalize",
  },
  D44: {
    was: 'two `.only` calls union (share-utils.ts shareAllCore, the `filter` list; mapping-utils.ts mappingsFromWorkspace, the selection)',
  },
  D45: {
    was: 'a `.patch` name that matches no dependency warns and an unknown `.only` name is silent (share-utils.ts applyPatches, shareAllCore); an unknown mapping `.only` name and a mapping `.package` covering no paths key warned (validate-mappings.ts warnUnmatchedMappingPatterns, warnUnmatchedMappingPackages)',
  },
  D46: {
    was: 'a top-level `skip` drops matching shared keys and mappings (resolve-shared.ts normalizeShared, mapping-utils.ts withoutSkippedMappings); the not-exported hint said to skip the entry point (package-info.ts getPackageInfo)',
    rows: ['R6', 'E1', 'E9'],
  },
  D47: {
    was: 'custom keys under one npm name were grouped under it: one dense record when their metadata matched, else records sharing its `packageName` (densify-externals.ts densifyExternals); a custom key is now a package of its own',
  },
  D48: {
    was: "bareImports listed each published entry point, so a package whose main entry was not published (unreached, or `exclude: ['.']`) had no name there and the bundler inlined its main entry; a package `exclude` emptied had no record and no name (get-bare-imports.ts getBareImports, resolve-shared.ts normalizeShared)",
    rows: ['R1', 'R5', 'E2', 'E3', 'E4', 'E5'],
  },
  D49: {
    was: 'a mapping published unreached was not walked, so a package only it imports was inlined, and the no-seed throw ignored what is published unreached, mapping or shared (get-used-dependencies.ts getUsedDependenciesFactoryCore)',
  },
  D50: {
    was: 'a library both a mapping and a shared package published both, with no warning; nothing compared the two (normalize-options.ts pruneToReached)',
  },
  D52: {
    was: 'a `*` include listed the files under each wildcard export its text before the `*` reaches, without `glob: true` (package-secondaries.ts listSecondaries)',
  },
  D53: {
    was: 'a package declared in a sub-project package.json was looked up from that folder (share-utils.ts packageJsonResolver, folderOf)',
    rows: ['M6'],
  },
  D54: {
    was: "a declared package that is not installed listed its main entry and was pruned when unreached, and a hand-written key's range was kept (resolve-shared.ts listEntryPoints, readPackages)",
  },
  D58: {
    was: 'a fromPackageJson call name with one `*` matched package keys as a pattern (select-packages.ts matchesAny, coversDeclared)',
  },
  D59: {
    was: "a `*` mapping key whose path has no `*` published the literal key ('@org/*'), which no import matches (resolve-mappings.ts assertEntries)",
  },
  D60: {
    was: '`{ range }` applies to the declared range when there is one, else to the installed version, unfloored (from-package-json.ts withDeclaredRange, version-lookup.ts applyAutoRequiredOptions)',
  },
  D61: {
    was: 'a protocol value declared over an install without a version is published as the range (version-lookup.ts publishedRequiredVersion)',
  },
  D62: {
    was: "a hand-written `requiredVersion` semver cannot read (`'workspace:*'`, `'latest'`) publishes `~` on the installed version, and `''` means `'auto'` (share-utils.ts withVersions); a mapping's top-level `version` of `null`, `''` or `'auto'` (even next to an override) read the library's or was published, and so was a library version that is not exact (mapping-version.ts explicitVersion)",
  },
  D63: {
    was: "the record's `version` is always the installed one; `requiredVersion: { version }` reaches only the range (shared-record.ts buildResult)",
  },
  D64: {
    was: 'a package without a package.json version was not walked, so a package only it imports was pruned (entry-point-resolver.ts resolveInstalledPackageInfo)',
  },
  D65: {
    was: "a custom entry published its version as written ('v1.4.2') (custom-dependencies.ts customEntries)",
  },
  D66: {
    was: "`build: 'separate'` built each entry point of a shared package, and each paths key of a mapping package, in a bundle of its own (shared-bundle-plan.ts planSeparate, mapping-bundle-plan.ts bundleNameFor)",
  },
  D67: {
    was: 'packages of one shared bundle that disagree on `chunks` warn, and the first listed wins (resolve-shared.ts warnChunksConflicts)',
  },
  D68: {
    was: "a pool bundle was named per share scope, from the package's own scope only (`<platform>-pool-<scope>-<label>`), so a package inheriting the top-level scope and one setting it built two bundles (normalize.ts sharedBundleOf, shared-record.ts packageRecord)",
  },
  D69: {
    was: 'the packages of one pool could differ in share scope; it got a bundle per scope (normalize.ts sharedBundleOf)',
  },
  D70: {
    was: 'packages with one `pool` label and different share scopes built silently',
  },
  D71: {
    was: 'a pool of one package kept every shared name bare (shared-bundle-plan.ts planSharedBundles)',
  },
  D72: {
    was: "a bundle was named by its folded name only (`<platform>-<seg>`, `mapping-<seg>`), so names folding alike ('@foo/bar', 'foo-bar') built in one bundle and had to agree on chunks (normalize.ts sharedBundleOf, mapping-bundle-plan.ts planMappingBundles)",
  },
  D73: {
    was: 'a shared package or custom entry chose its own platform (exports conditions, bundle, output tag); the top-level one was a default (resolve-shared.ts normalizeShared, custom-dependencies.ts CUSTOM_FIELDS)',
    rows: ['CU5'],
  },
  D74: {
    was: 'a bundle was named `<platform>-<seg>-<hash of name>`, `<platform>-pool-<seg>-<hash of label>` or `mapping-<seg>-<hash of name>`, the kind and platform as words; shared and mapping names were checked for clashes apart (normalize.ts bundleNameOf, mapping-bundle-plan.ts planMappingBundles)',
    rows: [
      'R1',
      'R2',
      'R3',
      'R4',
      'R5',
      'R9',
      'I1',
      'I2',
      'C1',
      'C2',
      'C5',
      'C6',
      'C7',
      'C8',
      'C9',
      'C10',
      'CU1',
      'CU2',
      'CU3',
      'CU4',
      'CU5',
      'E1',
      'E2',
      'E3',
      'E4',
      'E5',
      'E6',
      'E8',
      'E9',
    ],
  },
  D75: {
    was: 'a top-level `chunks` (default true) set the exposed bundle and every package bundle that set none (with-native-federation.ts, shared-bundle-plan.ts bundleChunks)',
  },
} satisfies Record<string, IntendedDiff>;

export type IntendedDiffId = keyof typeof INTENDED_DIFFS;
